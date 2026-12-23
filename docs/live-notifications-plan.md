# Live comment and message counts: plan

Status: **built on 2026-12-23.** The design is board 49 on the Figma "Screens" page. The rest of this file is the plan as approved; where the code differs, this list wins:

- **`inbox_rev` is raised by a database trigger** on `inbox_threads`, so no write path can forget it. A sync that finds nothing new does not raise it.
- **No `changed` message.** Each Page's count carries its `rev`; an open Inbox reloads when that number moves.
- **`maxDuration` is 300 s, not 800.** The server asks the browser to reconnect at about 280 s.
- **`LIVE_SOCKET` is on by default.** Set it to `off` for 15-second checks only.
- **Unread clears after a reply made on Facebook** only when a sync says Facebook has nothing unread and the Page spoke last, so an automatic reply alone never hides an unread chat.
- **The sidebar Page block keeps its outline;** the phone bar is flat. Both get a solid background on hover or press.
- **Counts and unread dots are red** (`--color-alert`) with white numbers, the owner's change on 2026-12-23. They were light before. The selected Page in the switcher has a background, not a check mark.
- **Two dots in the Page switcher.** Red, beside the arrows: another Page has something waiting. Yellow, on a Page's photo: it must be reconnected (no token, or Facebook refused it at the last sync; `needsReconnect` in `facebook/pages.ts`). A healthy Page has no dot.
- **Owner's decisions:** both steps, shared read state, Messages counts unread chats, no sound or pop-ups.

## Recommendation

Build it in two steps, each useful on its own:

1. **Counts that refresh every 15 seconds.** Both icons, the count per Page, one small endpoint. No WebSocket yet.
2. **One WebSocket on top.** New items then show within about 3 seconds. Step 1 stays as the automatic fallback.

The WebSocket is sound here because the app runs on Vercel Pro. Plain 15-second checking is cheaper and simpler, and the only thing it gives up is those few seconds.

Use **one** connection per open tab, not two. It carries every Page's counts, plus "something changed" for the selected Page. Two connections would double the reconnect and access-check work and add nothing.

## What the app does today (read from the code)

| Topic | Today |
|---|---|
| Messages from Facebook | Webhook (`messages`, `message_echoes`), plus a sync when someone opens the Inbox |
| Comments from Facebook | Webhook (`feed`: add, edit, remove, hide, unhide), plus the same Inbox sync |
| A Page without a working webhook | New items appear **only when someone opens the Inbox**. The daily cron does not sync the Inbox |
| Unread and needs reply | Two columns on `inbox_threads`, **shared by everyone** on the Page, not per person |
| Counts | `inboxCounts()` already returns unread chats and unanswered, visible comments, for one Page at a time |
| Refresh | Every tab makes 3 requests every 20 s, hidden tabs included. The open Inbox also reloads every 60 s |
| Access | Super admin: every Page. Contributor: assigned Pages, checked on the server |

Three gaps to fix as part of this work:

- **Replying in the Facebook app leaves a chat unread here.** `refreshThread` only ever adds unread. When the newest message is from the Page, unread should clear.
- **Loading the Inbox list can wait up to 8 s for Facebook.** A live refresh needs a read that skips the sync.
- **The Origin check skips GET requests**, and a WebSocket starts as a GET. The socket needs its own check.

## What the counts mean

| Icon | Counts | Goes down when |
|---|---|---|
| Comments | Comments still waiting for a reply, not hidden | Someone replies, hides it, or it is deleted |
| Messages | Unread chats | Someone opens the chat or replies, here or on Facebook |

- These are the definitions the Inbox already uses, so the numbers always agree.
- Ten messages from one person count as one chat.
- Because read state is shared, one person opening a chat lowers the count for everyone.
- The Page switcher shows one total per Page: comments plus messages.

## How it works

```
Facebook ──webhook──> /api ──saves──> Postgres (pages.inbox_rev + 1)
                                          │  one small query every 3 s per server instance
Browser <──WebSocket── /api/live <────────┘
        └─ fallback: GET /api/inbox/counts every 15 s
```

A webhook and a browser can land on different Vercel instances, so they need something shared. Postgres is that shared place. Each instance holding sockets asks "which Pages changed?" every 3 seconds, once for all its sockets.

### Options compared

| Option | Delay | Running cost | Verdict |
|---|---|---|---|
| **Polling every 15 s** | Up to 15 s | Almost nothing | Step 1, and the fallback |
| **WebSocket on Vercel + 3 s Postgres check** | About 3 s | See "Cost" | **Step 2.** Same login cookie, same deploy, no new service |
| Server-sent events on Vercel | About 3 s | Same as WebSocket | Works, but no cheaper, and changing Page needs a new request |
| WebSocket + Postgres LISTEN/NOTIFY | Under 1 s | Same, plus a direct database connection per instance | No. Neon's pooler does not support it, and listeners are lost when the database sleeps |
| WebSocket + Redis | Under 1 s | Another service | No. More to run for 2 seconds gained |
| WebSocket on Cloudflare Durable Objects | Under 1 s | Free allowance; idle sockets are not billed | Best if this must run on Vercel Hobby or grow to many people. Costs a second deployment and separate sign-in tickets |

### Connection

- New file `api/live.js`, separate from `api/index.js`, using the `ws` package and `maxDuration: 800`.
- The server closes each socket shortly before that limit with a "reconnect" code, so the browser reconnects quietly about every 13 minutes.

**Checks before accepting:** the `Origin` must match the app's host, and the session cookie must be valid. Otherwise the upgrade is refused. Tokens never go in the URL.

**Checks while open:** every 30 seconds the server re-reads each session, role and Page list.
- Signed out, expired or disabled: the socket closes.
- Page removed: its counts stop, and the browser reloads its Page list.

**Limits:** 1 KB per incoming message, two message types, a cap per user, and a ping every 25 seconds to drop dead connections.

### Messages

Ids and numbers only. Never names or message text.

```json
{ "v": 1, "type": "counts", "full": true, "pages": { "<pageId>": { "comment": 4, "message": 2, "rev": 812 } } }
{ "v": 1, "type": "changed", "pageId": "<pageId>", "rev": 813 }
{ "v": 1, "type": "access" }
```

- `counts` with `full: true` is the whole picture, sent on every connect. Later ones carry only the Pages that changed.
- `changed` goes only to tabs watching that Page. An open Inbox then reloads its list through the normal, access-checked API.
- The browser sends only `{"type":"watch","pageId":"…"}` and a pong. The server checks access to that Page.
- An event with an older `rev` than the one on screen is ignored.

### Browser behaviour

| Situation | What happens |
|---|---|
| Connection drops | Retry after 1, 2, 4… up to 30 s, with a random offset so tabs don't retry together |
| Two failed tries | Polling every 15 s takes over; the socket keeps retrying |
| Reconnected | Full counts arrive; nothing missed can stay wrong |
| Tab hidden for 5 minutes | Socket closes. It reconnects when the tab is shown |
| Several tabs | One socket each. All show the same shared counts |
| Page switch | Icons change at once from counts already loaded; the tab then watches the new Page |
| Sign-out | Socket closes and counts clear before the login screen |
| A new item in the chat being read | Marked read only while the tab is visible |

The existing 20-second refresh should also stop in hidden tabs. That lowers cost and lets the database sleep.

### Safety sync

A webhook can fail or not be set up. While someone has the app open, the server also syncs the selected Page at most every 5 minutes and the others at most every 15. The existing `claimSync` lock prevents double work. A comment sync uses up to 26 Facebook calls, so these intervals should not be shortened without checking the Page's rate limit.

## Changes by file

| Area | Change |
|---|---|
| Migration (next free number) | `pages.inbox_rev bigint NOT NULL DEFAULT 0`; a partial index on `inbox_threads (page_id, kind)` for rows that are unread or need a reply |
| `inbox/store.ts` | Counts for several Pages at once; raise `inbox_rev` after webhook events, read, reply and hide; clear unread when the Page replied last |
| `inbox/sync.ts` | Raise `inbox_rev` only when a thread really changed, or an open Inbox would keep re-triggering itself |
| `routes/inbox.ts` | `GET /api/inbox/counts`; an option to list without syncing. No strict query schemas, because Vercel adds `path` |
| `live/` (new), `api/live.js` (new) | Access rules as plain functions, the 3 s loop, the socket |
| `web/src/stores/live.ts` (new) | Counts per Page, connection state, fallback, reset on sign-out |
| `App.vue`, `InboxView.vue` | Icons, switcher counts, reload on `changed` |
| `vercel.json` | `api/live.js` duration and included files |
| `DEPLOY.md` | Role table row, new setting, correct the plan-specific cron note |

New dependency: `ws` (plus its types). No new paid service.

## Facebook limits

- Each Page needs its own webhook set up in Settings, subscribed to `feed` and `messages`.
- Meta documents `pages_manage_metadata` and `pages_show_list` for Page webhooks, and `pages_messaging` for messages. Reading comments also needs `pages_read_user_content`.
- The Meta app is unpublished. Messages from people without a role on the app may not arrive, and it is unconfirmed whether their comments do. **Live counts can only show what Facebook sends.**
- Comments on ads arrive; posts that are ads do not trigger webhooks themselves.

## Cost

Vercel bills memory for as long as an instance holds a socket. Assumes a 2 GB instance at the Washington, D.C. rate of $0.0106 per GB-hour.

| Someone has the app visible | Memory cost per month |
|---|---|
| 4 hours a day | about $2.50 |
| Around the clock | about $15.30 |

- People online together usually share an instance, so cost follows hours covered, not head count. A second instance would add to it.
- Pro's monthly usage credit can offset this.
- CPU and requests add cents.
- Neon stays awake while a tab is visible, as it already does today.
- **On Vercel Hobby, keep the socket off.** 360 GB-hours a month is 180 hours at 2 GB, and going over can pause the whole app.

## Tests

- **Unit:** who may see which Page, Origin check, event building (no text or names), stale `rev`, count rules, clearing unread after a Facebook reply, backoff timing.
- **Database** (local test database only): each action changes the right counts and raises `inbox_rev` once; a sync with nothing new raises nothing.
- **Socket:** refused without a session or from another origin; a contributor never receives another Page; sign-out and removed access close or trim the stream; full counts after reconnect.
- **Browser:** 0, 1, 99, 99+; Page switch; two tabs; hidden tab; offline; keyboard and screen reader labels; 375 px without sideways scroll.
- **After deploy:** a real comment and a real message with the Inbox closed; a connection kept past 13 minutes; Safari.

## Rollout and rollback

1. **Check webhooks first.** With the Inbox closed everywhere, comment on a post and message the Page. Look for calls to `/api/webhooks/meta/…` in the Vercel log. If comments don't arrive, fix that before building.
2. **Release step 1.** Compare the counts with the Inbox for a few days.
3. **Release step 2 switched off** (`LIVE_SOCKET=off` by default). Turn it on, then watch memory use and reconnects for a week.
4. **To roll back,** set `LIVE_SOCKET=off` and redeploy; the app returns to 15-second checks. The new column and index are harmless and can stay.

Pushing to `main` deploys production and runs the migration, so each release needs the owner's yes.

## Decisions for the owner

1. **Go with both steps, or stop after step 1?** Recommended: both.
2. **Shared or personal unread?** Recommended: keep shared, as today. Personal unread needs a new table and changes how the Inbox works.
3. **What should Messages count?** Recommended: unread chats, as the Inbox does. The alternative is chats without a reply.
4. **Sound or desktop pop-ups?** Recommended: not now.

## Not verified

- Whether production receives comment webhooks, and from people without a role on the Meta app.
- The production function's region and memory size, so the cost table is an estimate.
- The Neon plan in use.
- That a separate `api/live.js` coexists with the `/api/:path*` rewrite. Vercel documents that files win over rewrites; it needs one real deploy to prove.
- That every target browser accepts a same-site WebSocket under `connect-src 'self'`. If one doesn't, add the `wss://` address to the policy.

## Sources (read 2026-12-23)

- [Vercel: WebSockets](https://vercel.com/docs/functions/websockets), [limits](https://vercel.com/docs/functions/limitations), [pricing](https://vercel.com/docs/functions/usage-and-pricing), [rewrites](https://vercel.com/docs/project-configuration/vercel-json)
- [Neon: connection pooling](https://neon.com/docs/connect/connection-pooling), [compatibility](https://neon.com/docs/reference/compatibility), [scale to zero](https://neon.com/docs/introduction/scale-to-zero)
- [Cloudflare: Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Meta: webhooks for Pages](https://developers.facebook.com/documentation/pages-api/webhooks-for-pages), [Page webhook reference](https://developers.facebook.com/docs/graph-api/webhooks/reference/page)
