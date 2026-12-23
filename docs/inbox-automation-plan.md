# Inbox automation: automatic Messenger replies per Page

Status: **concept approved by the owner on 23 Dec 2026 ("Approve concept"), nothing built.** Before the build starts: the no-role test (section 1), the owner's approval of the canvas library (section 5). Figma: boards 51 to 54 in "Page Manager — Dashboard Concept" (file `Z3XrfSH28WGVMducWFpavU`), to the right of board 50.

Goal: business and sales Pages (not Skye) answer customers who ask a question or want a quote, by themselves, inside Facebook's rules, with a person able to take over at any moment.

This changes a decision in `docs/inbox-integration.md` ("It never replies on its own", "No AI label on replies"). Automatic sending becomes a deliberate, per-Page exception: off by default, logged, and stoppable in one click. Replies a person sends stay as they are.

## 1. What Facebook allows

Read from Meta's developer pages on 23 Dec 2026. "Verified" means the fact was on the fetched page; quotes came through a summarising fetch, so re-check any before quoting it elsewhere.

| Rule | What it means here | Source |
|---|---|---|
| **24-hour window** (verified). A Page may message a person for 24 hours after their last action (a message, a button click, a reaction, a comment). Promotional content is allowed inside it. Send with `messaging_type: RESPONSE`. | Every automatic reply answers a message that just arrived, so it is always inside. The assistant never starts a conversation and never follows up later. | [Send messages](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages), [Policy](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy) |
| **`HUMAN_AGENT` tag** (verified wording; the explicit "no bots" sentence is not verified). "For a message sent to a customer from a human agent"; lets a representative "manually respond" for 7 days. Needs App Review and business verification. Developer policy 5.6.1.b: use a tag only for its intended purpose. | An automatic reply must never use it. The app does not have it anyway. | [Human Agent feature](https://developers.facebook.com/docs/features-reference/human-agent), [Developer policies](https://developers.facebook.com/devpolicy/) |
| **Other tags** (verified). `CONFIRMED_EVENT_UPDATE`, `ACCOUNT_UPDATE` and `POST_PURCHASE_UPDATE` return error 100 since 27 Apr 2026. Their replacement (utility templates, Marketing Messages) needs separate permissions. | Nothing can be sent after 24 hours. Not designed for. | [Changelog](https://developers.facebook.com/documentation/business-messaging/messenger-platform/changelog) |
| **Say it is automated** (verified). "When required by applicable law, automated chat experiences must disclose that a person is interacting with an automated service": at the start, after a long gap, and when a chat moves from a person to automation. California and Germany are named; elsewhere it is recommended. | Owner's decision: no opening line; the assistant answers straight away as the Page. It never claims to be a person and says it is the Page's automated assistant when asked. A Page with customers where the law requires disclosure can add an opening line in its limits. | [Policy](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy) |
| **Stop requests** (verified). Policy 5.2.b: respect requests to block, stop or opt out at once. | Built into the app since 23 Dec 2026: every message is checked for a plain "stop" before the workflow runs (`stop` in `walk.ts`), and the Agent catches typos and other wordings (its "stop" outcome). The person gets no reply and the chat goes to the team. The assistant stays out until the chat is given back or the Page's quiet hours pass. | [Developer policies](https://developers.facebook.com/devpolicy/) |
| **Data** (verified). 5.6.6.a: do not ask for card or bank account numbers. 5.6.5: no patient data. | Fixed in the prompt and checked on the reply. | [Developer policies](https://developers.facebook.com/devpolicy/) |
| **A path to a person**. No general rule found, but Meta expects apps and the Page inbox to coordinate, and a person replying in Meta Business Suite takes control of the chat. | The assistant stops when a person replies, from this app or from Business Suite (seen through `message_echoes` and its `app_id`). | [Conversation routing](https://developers.facebook.com/documentation/business-messaging/messenger-platform/conversation-routing), [Message echoes](https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks/webhook-events/message-echoes) |
| **Webhooks** (verified). Answer `200` within 5 seconds; Meta retries a few times, alerts after 15 minutes of failures and unsubscribes the app after 1 hour. Deduplicate yourself. | Acknowledge first, work afterwards; one run per message id. | [Webhooks](https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks) |
| **Rate limits** (verified). 300 Send API calls a second per Page; 200 × engaged users per day. The 2,000-character text limit is from memory, not a fetched page. | Not a constraint. Replies are kept under 600 characters. | [Rate limiting](https://developers.facebook.com/documentation/business-messaging/messenger-platform/overview/rate-limiting) |
| **AI replies**. No Messenger rule specific to third-party AI replies was found; the automated-chat rules above apply. | | |

### Two things to confirm before building

1. **Can this app receive real customers' messages at all?** Meta's pages disagree. The webhooks page says Standard Access gets notifications only "from people who have a role on your app" and lists publishing the app as a prerequisite; the overview says App Review is "not required if you only send and receive messages for your own Facebook Page". The app is unpublished and has only been tested with the owner's own account. **Test:** message a business Page from a Facebook account with no role on the app or Page, and reply from the Inbox. If it works, build. If the message never arrives or the reply is refused, the automation can be built and tested but not used with customers until Meta allows it. No approval path is planned, so in that case the feature stays a tested prototype. This is the largest risk in the plan.
2. **Meta Business Agent.** If Meta's own AI agent is on for a Page, this app receives messages on `standby` and its sends can fail (error 10, subcode 2018300). Keep it off on Pages that use this automation.

### Scope: the live 24 hours only (owner, 23 Dec 2026)

Confirmed by the owner: the automation is for the live 24 hours after a customer's message only. There is no Human Agent tag, no Meta approval or verification path, and nothing is sent outside the window. A message that is already older than 24 hours when the assistant would answer it (a late sweep, or a Page switched On after messages arrived) gets no reply: the run is logged as "Skipped: over 24 hours since their message" and the chat is left for a person. Turning a Page On never answers old messages. If Meta ever approved Human Agent, only people's replies would gain time, never the assistant's.

## 2. The design (recommendation)

**Name.** It has no name of its own: it speaks as the Page, under the Page's name (owner, 23 Dec 2026). Inside the app it is called "the assistant", only so the team can tell automatic replies from their own. Nothing is called "Human Agent": that is Meta's name for replies a person writes.

**Where.** A new sidebar entry **Automation**, owner only.
- `/automation`: one line per Page with its state, replies today, chats waiting for a person, month's cost, last reply. The row opens the Page. "Pause all" is the only button (board 51).
- `/automation/:pageId`: that Page's **Workflow** (board 52).
- `/automation/:pageId/activity`: its **Activity** log (board 53).

**The per-Page switch: Off · Test · On.** Off by default. Turning On asks once ("Turn on for <Page>").
- **Test** is the dry run: the assistant does everything except send. The reply is saved as the chat's draft, marked "Test reply · not sent", and listed in Activity.
- **Paused** is a marked, temporary stop that remembers the previous state. A person pauses (a row, "Pause all", or from a phone), or the assistant pauses itself after 3 refused sends in a row, when the Page's daily cap is hit, or when the AI budget pauses AI features. Resume restores the previous state.

**Workflow = a canvas of steps joined by connectors** (owner, 23 Dec 2026; this replaces the first draft's ordered rule list). Each Page has one workflow. Steps are dragged in from a list on the left and connected by dragging from a dot. A step shows one line on the canvas; clicking it opens a **drawer** on the right with its full details.

| Step | What it does | Ways out |
|---|---|---|
| Trigger | New Messenger message, inside the 24 hours. One per workflow, cannot be removed. | Next |
| Condition | In business hours · first message of a chat · the chat has a tag. Never words in the message: they miss typos and other wordings, so the Agent decides those (owner, 23 Dec 2026). Older workflows keep "asks for a person" and "mentions a keyword" until they are deleted. | Yes, No |
| Agent | The AI. Instructions in the owner's words, capability switches, model, replies per chat. | Its outcomes: Quote ready, Not sure, and so on |
| Saved reply | Sends one saved reply (no AI, no cost). | Next |
| Collect details | Asks for the listed details until they are complete. | Complete |
| Tag, Note | Tags the chat, or writes a note on the customer. | Next |
| Hand over | Passes the chat to the team, optionally with a summary. Ends the path. | None |

**The Agent's capabilities** are switches in its drawer; the agent chooses which to use in each chat: answer from saved replies, answer from Page data, collect quote details, send a photo from Assets, write a note on the customer, tag the chat. Handing over to a person is not one of them: every Agent can, by its way out "Not sure". The drawer's Model line opens **the same model picker as Settings** (search, maker logos, speed, price, rating, make default, details card); the choice applies to that Agent step only. The full prompt is one click away.

**Writing the agent's instructions** (owner, 23 Dec 2026). The instructions box in the Agent's drawer is the shared `AiTextBox` already used for the Page's instruction in Settings: a preview / code toggle and a wand in its corner. The wand writes the instructions when the box is empty and improves them when it is not, in place: it shows the step and elapsed time, can be stopped, and the result appears with new wording in blue to Accept or Discard, with the model and cost. Its basis is what the app already holds for the Page: the persona and rules, the posting habit and post insights (the same sources "Plan a week" reads), and what customers ask in the Inbox. The result names the sources it used. The owner never writes the capabilities: the app adds the switched-on ones to the prompt, and "Show the full prompt" shows the whole of it. To confirm at build time: `AiTextBox` takes `noun: "instruction" | "rules"` and polishes through a Settings endpoint, so it needs a third job for agent instructions; and Inbox insight is stored per customer today, so a Page-level summary of common questions has to be computed.

**Rules the canvas enforces.** Every path ends in a reply or a hand over. A Condition has a step on both exits. The Agent decides when someone wants a person; an older workflow's "Asks for a person" step always leads to Hand over and can be deleted. Deleting a step joins what was around it (`removeStep` in `addStep.ts`). A workflow that breaks one of these cannot be deployed, and the message says which step.

**Draft, Playground, Deploy.** Edits go to a draft; customers keep getting the deployed version. The **Playground** runs the draft: the owner chats as a customer, and beside the chat sees the path each message took, which capabilities the agent used, the model, cost and time. It can be stopped, can pretend a time ("as if: outside business hours"), sends nothing to Facebook and saves nothing to the Inbox. **Deploy** is the page's one primary button and asks once. Deployed versions are kept and can be rolled back. A new Page starts from a ready-made workflow ("Answer and collect quotes"). Asked for on 23 Dec 2026: more templates (`server/src/automation/templates.ts`: quotes, orders, bookings, questions, after hours only, and four for creators: casual chat, welcome new followers, game host, fan chat and brand deals). Picked from a list with a preview of the steps (board 56, approved and built 23 Dec 2026), for a Page with no workflow and later from "Templates" in the builder.

Tablets and phones show a one-line note instead of the builder; Activity and Pause work there.

**Adding steps.** Each side of a step carries a + (board 58, approved and built 23 Dec 2026). On top goes before the step, any other side after it, and whatever followed stays connected. The rules are in `web/src/lib/addStep.ts`.

**How it looks.** Cards are an icon and what the step does (board 59, approved and built 23 Dec 2026). While a message goes through, a light runs around the step at work, passed steps and lines turn green, and a held or failed step says why. Cards are drawn 232 wide but positions are saved for 190 (`CARD` in `addStep.ts`), so `WorkflowCanvas.vue` spreads the columns to match and saved workflows need no change.

**An agent's capabilities** are round nodes under its card, each with its own drawer, and a + adds one (board 61, approved and built 23 Dec 2026). They are still the switches in `config.capabilities`, so nothing saved changed. What an agent uses is below it and where the chat goes is on its right (owner, 23 Dec 2026), so handing over is only the way out "Not sure", never a round node. The space under an agent is theirs, so its ways out leave from its right. `makeRoom` in `addStep.ts` moves the steps of older workflows there when they are opened, which doesn't count as a change to deploy. During a run each capability lights up as it is used: `runCall` reports it, `saveUsed` keeps it as an open last step of the run's path until the agent is done, and the finished step lists them in `used`.

**The Agent's card** (board 62, approved and built 23 Dec 2026) has its model's logo in the top-left corner and a row for each way out: Answered, Quote ready when it takes quote details, and Not sure. Each row has its own point, so what it leads to sits beside it in the same order, and the reply is always first. `addStep.ts` holds the card's measurements and keeps that space free; `templates.ts` lays out new workflows to match. Older workflows move into place when they are opened.

**Reply in Messenger** is a card drawn where a path answers the customer (board 60, approved 23 Dec 2026; `web/src/lib/replyCards.ts`). It isn't a step: nothing is saved, and it can't be moved or deleted. In Watch live and past runs it says what became of the reply, and only one Facebook accepted turns green. A path that ends in a hand over has none, even when it says something first.

**Collect quote details.** The Page lists the details it needs (item, quantity, delivery city, date, mobile number). The assistant asks for what is missing, a question or two at a time, then confirms, writes the summary into the notes on that person, and hands over. It never gives a price for a quote; a person does.

**What it may say.** Only what the Page gave it: saved replies and Page data. The existing draft rule stays: a fact it was not given becomes a `[blank]`. A reply with a blank is **not sent**; the chat is handed over and the text is kept as a draft. This is the main protection against invented prices.

**Limits.** With the canvas, "Runs" and business hours are a Condition step, and the model and replies per chat sit in the Agent's drawer. The Page-wide ones (replies per Page per day, quiet after a person replies, the optional opening line) are in a "Limits" drawer opened from the builder's header (board 52, section A4). They are saved on their own and need no deploy.
- Opening line: none by default. Optional text for Pages that need to say up front that the reply is automated.
- Runs: always, only in business hours, or only outside them. This replaces a separate "quiet hours" setting: because the assistant only answers incoming messages, the one question is when it should stand down.
- Business hours, in the Page's time zone.
- A chat passed to the team that nobody picked up yet: the assistant goes on answering, the chat stays marked as waiting, and the same "passed to our team" or "closed" line is not repeated (`stillWaiting`, owner, 23 Dec 2026). Someone who asked to stop is left alone.
- After a person replies: quiet in that chat until it has been idle for 24 hours (or "Give back to the assistant").
- Replies per chat per day (default 6), then hand over. Replies per Page per day (default 300), then pause.
- Model, with the estimated cost per reply. Default to a small, fast model.
- Fixed and shown: only answers a message that just arrived; never states a price, date or stock it was not given; never asks for card or bank numbers; never says it is a person.

**Activity.** One line per event: time, customer, the step that answered, reply, cost. A normally sent reply has no mark; only handovers, held-back replies, skips and failures do. Hover or focus shows the customer's message, the full reply, the path it took, what the agent used, model, tokens and how long it took.

**In the Inbox (board 53).**
- Automatic messages are marked "Assistant" with the AI mark.
- While it is handling a chat, a band says so with **Take over**. Sending a reply by hand takes over too.
- A handed-over chat shows why in an amber band; the details are in the notes; "Give back to the assistant" is available.
- Chats the assistant is handling do not count as waiting. Handed-over chats do, with an amber dot in the list.

**Roles** (to add to DEPLOY.md's table when built).

| | Super admin | Contributor |
|---|---|---|
| Automation page: workflow builder, Playground, Deploy, Off · Test · On, Activity | ✓ | – |
| Pause and resume a Page's assistant (in the Inbox; each one is logged in Activity with the person's name) | ✓ | Assigned Pages only |
| Inbox: see assistant messages, Take over, Give back (logged the same way) | ✓ | Assigned Pages only |

**Phones.** Automation is an admin tool: a one-line note, plus "Pause all", because stopping must not need a desk. Take over works in the phone Inbox.

## 3. How a reply runs on Vercel

Recommendation: **the existing webhook, `waitUntil`, and a database claim**, with a 5-minute sweep as the safety net. No new infrastructure.

1. Meta calls `POST /api/webhooks/meta/:pageId`. Signature check and `applyEvents` as today; answer `200` at once.
2. For each new customer message on a Page that is On or Test, start the run with `waitUntil` (already used in `routes/inbox.ts`; the function allows 300 s).
3. **Claim**: insert into `automation_runs` with a unique `(page_id, trigger_mid)`. A duplicate delivery loses the insert and stops. This is the idempotency guarantee.
4. **Settle**: wait 8 seconds, then continue only if this is still the chat's newest customer message; otherwise the newer message's run answers for all.
5. **Checks**, in order, each with a logged reason: state On/Test; "Runs" setting and hours; no person in charge; chat cap; Page cap; AI budget (`assertBudget`); still inside 24 hours (outside: logged as skipped, no reply, left for a person).
6. **Walk the deployed workflow** from the Trigger: Conditions are plain code (no AI); a Saved reply step costs nothing. At an Agent step, one AI call with the enabled capabilities as tools, at most 4 tool steps, returns the reply and an outcome (for example "quote ready", "not sure") that picks the exit. The Playground uses the same walker with sending switched off.
7. **Reply checks**: no `[blank]` (`findGaps`), no persona leak (`leaksPersonaNotes`), no request for card or bank numbers, length limit. Any failure → hand over, keep the text as a draft.
8. **Send** as `RESPONSE` (never a tag), store the item marked automated, record the cost, close the run. Seen and typing: see below.
9. **Any error** (AI timeout after one retry, Graph error, missing token) → no reply, hand over, run closed as failed with the reason. Never silent.

**Seen and typing** (owner asked for these on 23 Dec 2026; drawn on board 52, section A4; approved the same day, "Approve switches"; built, and locked with automatic sending; moved into the workflow the same day, board 63). Two capabilities of each Agent, "Seen" and "Typing", both attached to a new one. They were per-Page switches in the Limits drawer before: an Agent saved without them follows what those said (`withSigns` in graph.ts), so no Page needed a new deploy. A path with no Agent shows neither; a Collect details step has no capabilities and still follows the old switches. They use Meta's sender actions ([docs](https://developers.facebook.com/docs/messenger-platform/send-messages/sender-actions)): `POST /{page-id}/messages` with only `recipient` and `sender_action` (`mark_seen`, `typing_on`, `typing_off`), each in its own request, never together with a message.
- Order: checks pass -> the Agent starts -> `mark_seen` -> `typing_on` -> the reply. On a hand over, a held reply or an error after `typing_on`, send `typing_off`.
- Only in On. Test, Off, Paused, skipped chats and chats a person is handling send neither, so a customer is never shown "Seen" or "typing" with no reply coming.
- They are best effort: a failure is logged, kept with the run (amber on the canvas) and never stops the reply.
- Not stated on Meta's page: how long `typing_on` lasts, and whether the 24-hour window applies to sender actions. Test both; the design only uses them inside the window anyway.
- They are visible to the customer, so they belong to the same build step as automatic sending and wait for the no-role test.

**A person in charge.** Set when anyone sends from the app (`sendMessage`) or when a `message_echoes` event arrives that this app did not send (each automatic message carries its run's id as `metadata`, which its echo returns). Cleared after 24 idle hours or by "Give back".

**Safety net.** A cron every 5 minutes finds customer messages on On/Test Pages with no finished run. Under 15 minutes old: run now. Older: hand over (a late automatic answer reads worse than a person's). It also closes runs stuck longer than 5 minutes, the longest a function may run. This needs a Pro cron (DEPLOY.md still says Hobby; the notes say the account is on Pro: confirm).

Why not Vercel Queues or Workflow: both work, but they add a dependency for a job that is short, idempotent and already covered by a claim row and a sweep. Revisit only if volume or multi-step waits (for example, a follow-up the next morning, which Facebook's 24 hours mostly rules out anyway) appear.

## 4. Data model (migration outline)

One migration, `inboxAutomationMigration`, appended after the last entry in `db.ts`.

```sql
-- One row per Page that has opened Automation.
CREATE TABLE automation_pages (
  page_id        text PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  mode           text NOT NULL DEFAULT 'off' CHECK (mode IN ('off','test','on')),
  paused_at      timestamptz,            -- set = paused; mode keeps what to resume to
  paused_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  paused_reason  text,                   -- null when a person paused
  settings       jsonb NOT NULL,         -- disclosure line, runs, business hours, caps, quiet-after-person hours, quote details
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid REFERENCES users(id) ON DELETE SET NULL
);

-- A workflow is stored whole, as a validated graph. One draft and many deployed versions per Page.
CREATE TABLE automation_workflows (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  status       text NOT NULL CHECK (status IN ('draft','live','old')),
  graph        jsonb NOT NULL,           -- { nodes: [{ id, kind, config, x, y }], edges: [{ from, exit, to }] }
  deployed_at  timestamptz,
  deployed_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX automation_workflows_one_draft ON automation_workflows (page_id) WHERE status = 'draft';
CREATE UNIQUE INDEX automation_workflows_one_live  ON automation_workflows (page_id) WHERE status = 'live';

-- The log, and the idempotency claim.
CREATE TABLE automation_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  thread_id    uuid NOT NULL REFERENCES inbox_threads(id) ON DELETE CASCADE,
  trigger_mid  text NOT NULL,
  workflow_id  uuid,                     -- the version that ran; no FK, the log outlives it
  path         jsonb,                    -- the steps walked, the agent's capabilities used
  step_label   text,
  outcome      text CHECK (outcome IN ('sent','test','handover','not_sent','skipped','failed')),  -- team actions go to automation_events
  reason       text,
  reply_text   text,
  sent_mid     text,
  provider     text, cost_usd numeric, tokens int, duration_ms int,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  UNIQUE (page_id, trigger_mid)
);
CREATE INDEX automation_runs_page ON automation_runs (page_id, started_at DESC);

-- Who paused, resumed, took over or gave back, and when. Shown in Activity beside the runs.
CREATE TABLE automation_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  thread_id  uuid REFERENCES inbox_threads(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('pause','resume','take_over','give_back','mode','deploy','rollback')),
  detail     text,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,   -- null = the assistant paused itself
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_events_page ON automation_events (page_id, at DESC);

ALTER TABLE inbox_items   ADD COLUMN automated boolean NOT NULL DEFAULT false;
ALTER TABLE inbox_threads ADD COLUMN handler text NOT NULL DEFAULT 'none' CHECK (handler IN ('none','assistant','person')),
                          ADD COLUMN handed_over_at timestamptz, ADD COLUMN handover_reason text,
                          ADD COLUMN quote jsonb;   -- details collected so far
```

Notes: settings and the workflow graph are validated (and the graph is checked against the canvas rules again on deploy, on the server) with zod on the way in and out. `inbox_threads.handler` and `handed_over_at` must be added to the `inbox_threads_rev_change` trigger so live counts move. The waiting index and counts change so assistant-handled chats are not counted and handed-over ones are. Rollback: set every Page to `off`; the tables can stay.

## 5. Pieces to build

**Server**
- `server/src/migrations/automation.ts`, registered in `db.ts`.
- `server/src/automation/`: `settings.ts` (zod schemas, defaults), `graph.ts` (graph schema, the deploy checks, the starter workflow; pure, tested), `walk.ts` (walks a graph for one message; pure apart from injected step runners, tested), `capabilities.ts` (the agent's tools), `prompt.ts` (the agent prompt; reuses `identityBlock`, saved replies, notes; replies as the Page with no opening line, never claims to be a person and says it is automated when asked; today's draft rule says never to mention AI), `run.ts` (claim, settle, checks, match, reply checks, send, log), `handover.ts`, `sweep.ts`.
- `inbox/send.ts`: a system send path (no user) that always uses `RESPONSE`; mark the chat as with a person on every human send.
- `inbox/store.ts` and `webhook.ts`: keep `app_id` from echoes; set handler on outside replies.
- `routes/automation.ts`: owner routes for overview, a Page's draft and live workflow, deploy and roll back, mode, activity, the Playground (stoppable, counts toward spend, never sends); pause/resume and take-over/give-back also for contributors on assigned Pages. Every route checks the Page server-side.
- `routes/inbox.ts`: call the run from the webhook with `waitUntil`; add the sweep to a cron.
- Spend: record each AI request as feature `text` with a label such as "Inbox auto-reply" so it shows in AI spend and counts against the budget. Check how `recordSpend` handles a request with no user.
- Custom metrics (`metric()`): replies sent, handovers, failures, time to reply.

**Web**
- Routes `/automation`, `/automation/:pageId`, `/automation/:pageId/activity`; sidebar entry (owner); a new icon in `Icon.vue`.
- `AutomationView.vue` (overview), `AutomationPageView.vue` with Workflow and Activity; components for the canvas, step list, step drawer (uses the shared `ModelPicker`), Playground, deploy dialog, mode switch, activity table and details card.
- Inbox: assistant mark on items, the "assistant is replying" band, handover band, "Give back", amber dot in `ThreadList.vue`, "Test reply" label on drafts.
- Uses the shared `Dropdown`, `ModelPicker`, `AiStatus`, status bar and skeletons.
- **One new dependency, needs the owner's approval:** a canvas library for nodes and connectors. Vue Flow (`@vue-flow/core`) is the usual choice for Vue 3. Checked on the npm registry on 23 Dec 2026 (not installed, not run): version 1.48.2, MIT, peer `vue ^3.3.0` (the app is on Vue ^3.5.48, so it fits), a plain Vue library with no Vite plugin. Two cautions: its last release was 28 Jan 2026, eleven months ago, and it brings `@vueuse/core` ^10.5 and four small d3 packages, none of which the app has today. Pin the exact version and confirm it builds under Vite 8 in the first build step. Writing drag, connect, pan and zoom by hand is possible but is weeks of work and worse keyboard access.

**Docs**: DEPLOY.md (role rows, cron, how it runs), `docs/inbox-integration.md` (the two decisions that change).

## 6. Risks

| Risk | Handling |
|---|---|
| The app cannot message real customers under Standard Access | Run the no-role test first (section 1). Do not build before the result. |
| The AI states something wrong | Answers only from saved replies and Page data; blanks block sending; Test mode first; Activity shows every reply. |
| A customer tries to instruct the AI | Its tools are only the capabilities switched on, each limited to this chat and this Page (it cannot message anyone else, read other chats or change settings); customer text is quoted as data; reply checks run after it. |
| Assistant and a person answer the same chat | A person's reply (app or Business Suite) silences it; the 8-second settle; one run per message. |
| Runaway cost or a loop with another bot | Per-chat and per-Page caps, AI budget, self-pause. |
| Missed or duplicate webhooks | Unique claim; 5-minute sweep; late messages go to a person. |
| Meta treats it as an undisclosed bot | Accepted by the owner: no opening line. Meta requires one only where the law does (California, Germany are named). The assistant never claims to be a person, answers honestly when asked, and a Page can add an opening line. Whether Messenger itself labels these replies as automated was not verified. |
| Customers' data goes to an AI provider | Same providers and per-Page keys as today's drafts, now without a person choosing each time. The model picker's privacy note applies; state it on the workflow page. |
| An agent that picks its own actions is less predictable than fixed rules, and costs more per reply | Playground before deploy, Test mode on real messages, the path and capabilities in every Activity line, a cap of 4 tool steps per reply, per-chat and per-Page caps. |
| The builder is the largest part of the build | Build order puts the walker and Playground first with the starter workflow, the canvas editor after. |
| Meta Business Agent also answering | Keep it off on those Pages; detect `standby` events and show "Finish setup". |

## 7. Decisions

Decided by the owner on 23 Dec 2026:
- **Scope:** the live 24 hours only (section 1).
- **Name:** the assistant speaks as the Page, under the Page's name. No separate persona.
- **Who may pause:** contributors too, on their assigned Pages, and every pause, resume, take-over and give-back is logged with their name. Only the owner edits a workflow, deploys it or turns a Page On.
- **Opening line:** none. It replies to the question straight away.
- **First Page:** the owner’s own Page, in Test.
- **Builder:** a canvas with flow nodes and connectors, an Agent step with capabilities, a drawer for a step's full details, the Settings model picker, and a Playground before deploying.

Still open:
1. **The no-role test result** (blocks the build).
2. **Default caps**: 6 replies a chat and 300 a Page per day were not answered; they stay as the starting defaults and are editable per Page.
3. **The canvas library** (section 5): approve Vue Flow after its version check, or choose another.
4. **Later, not now**: automatic replies to public comments; reminders to the team when a handed-over chat nears 24 hours.

## 8. Build order (after approval)

1. No-role test on one business Page. Stop if it fails.
2. Migration, settings and graph schemas, the deploy checks, the starter workflow, the walker with tests.
3. The run in **Test mode only**: webhook hook, claim, settle, checks, walker, agent with capabilities, reply checks, draft + log. No sending code yet.
4. Automation overview and the Playground, running the starter workflow.
5. The canvas builder: steps, connectors, drawer, model picker, draft, deploy, versions.
6. Activity tab and details card.
7. Inbox changes: marks, bands, Take over, Give back, Pause, counts.
8. Sending (On), the turn-on dialog, pause and self-pause, the sweep cron.
9. Docs, role table, metrics. The first Page in Test for a few days, then On.

Each step is checked against boards 51 to 54; a deliberate difference goes back to the concept first.
