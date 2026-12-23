import { setTimeout as sleep } from "node:timers/promises";
import { one } from "../db.js";
import { config } from "../config.js";
import { AutoSendError, sendAutomatic } from "../inbox/send.js";
import { clearAssistantDraft, getThread, listItems, saveAssistantDraft, type StoredMessage } from "../inbox/store.js";
import { windowLeftMs } from "../inbox/text.js";
import { BudgetError } from "../spend/spend.js";
import { titleOf, type Capability, type CustomerSigns, type Node } from "./graph.js";
import { chatState, heldEffects, NO_EFFECTS, pageContext } from "./context.js";
import { execute, newUsage } from "./execute.js";
import { assistantTakes, handOver, personInCharge, stillWaiting } from "./handover.js";
import { inReplyOrder, whoAnswered } from "./order.js";
import { SETTLE_MS } from "./settings.js";
import { customerSigns } from "./signs.js";
import { answersIn, claimRun, dailyUse, dayStart, finishRun, getAutomation, liveWorkflow, pause, refusedInARow, saveProgress, saveUsed, SENDING, stillOpen, type RunEnd } from "./store.js";
import { saveSnapshot } from "./snapshot.js";
import { ASKED_TO_STOP, type PathStep } from "./walk.js";

/**
 * One automatic answer to one customer message, started from the webhook after Meta has its reply.
 *
 * In Test the workflow runs on the real message, and what it would have said is saved as the chat's draft and logged.
 * Nothing else is written: not the chat's tags or quote, nor the notes on the person.
 *
 * On, the assistant takes the chat, sends the reply and saves what it learned. Whatever stops a reply (a check, the AI,
 * Facebook) hands the chat to the team with the reason, so a customer is never left without anyone. Each message is
 * claimed once and its reply sent at most once. While automatic sending is locked a Page that is On runs nothing.
 */

/** The whole run, AI included. Well inside the function's 300 seconds. */
const RUN_MS = 100_000;
/** After this many refused replies in a row something is wrong with the Page, not with one chat. */
const MAX_REFUSED = 3;

export async function handleMessage(m: StoredMessage, o: { settleMs?: number } = {}): Promise<void> {
  const state = await getAutomation(m.pageId);
  const live = state.mode === "on";
  if (state.mode === "off" || state.paused || (live && !config.automaticSending)) return;
  const workflow = await liveWorkflow(m.pageId);
  if (!workflow) return;
  const trigger = workflow.graph.nodes.find((n) => n.kind === "trigger")!;
  const runId = await claimRun({ ...m, mode: state.mode, on: { workflowId: workflow.id, stepId: trigger.id } });
  if (!runId) return; // Meta delivered it again
  const claimed = Date.now();
  const usage = newUsage();
  // Where the run is, so it can be watched, and so one that fails still says where it stopped.
  let path: PathStep[] = [];
  let on: { n: Node; since: number } = { n: trigger, since: claimed };
  /** The signs of each step that has waited for the AI. */
  const showing = new Map<string, CustomerSigns>();
  let signs: ReturnType<typeof customerSigns> | null = null;
  const withSigns = (steps: PathStep[]) =>
    steps.map((s) => {
      const now = showing.has(s.id) ? signs!.of(showing.get(s.id)!) : {};
      return Object.keys(now).length ? { ...s, signs: now } : s;
    });
  const end = (e: RunEnd) => finishRun(runId, { workflowId: workflow.id, ...e, path: withSigns(e.path ?? path) });
  /** The log is worth less than the answer: a problem here never stops a run. */
  const note = (what: Promise<unknown>) => what.catch((e: unknown) => console.error("[automation] run not fully logged:", e instanceof Error ? e.message : e));
  /** One at a time: "Seen" and "typing…" are answered whenever Facebook is ready, and an older path must not land last. */
  let writes: Promise<unknown> = Promise.resolve();
  const record = (write: () => Promise<unknown>) => (writes = writes.then(() => note(write())));
  /** What the step that waits for the AI has used so far; null when none does. */
  let using: Capability[] | null = null;
  const recordOpen = () => record(async () => using && saveUsed(runId, withSigns(path), withSigns([{ id: on.n.id, kind: on.n.kind, title: titleOf(on.n), detail: "", used: using }])[0]!));

  try {
    if (!windowLeftMs(m.at)) {
      await note(saveSnapshot(runId, m.pageId, { workflow, mode: state.mode, settings: state.settings }));
      return void (await end({ outcome: "skipped", reason: "over 24 hours since their message" }));
    }
    await sleep(o.settleMs ?? SETTLE_MS);
    if (!(await isNewest(m))) return void (await end({ outcome: null }));
    const waited: PathStep = { id: trigger.id, kind: "trigger", title: titleOf(trigger), detail: "Waited for more messages", ms: Date.now() - claimed };
    path = [waited];
    // A draft for an earlier message is out of date now, whatever comes of this one.
    await clearAssistantDraft(m.threadId);

    const now = await getAutomation(m.pageId);
    await note(saveSnapshot(runId, m.pageId, { workflow, mode: state.mode, settings: now.settings }));
    if (now.mode !== state.mode || now.paused) return void (await end({ outcome: "skipped", reason: now.paused ? "paused" : "switched off" }));
    const thread = await getThread(m.threadId);
    if (!thread) return;
    const items = await listItems(thread.id, 40);
    const answered = whoAnswered(items, m.at);
    if (answered) return void (await end({ outcome: "skipped", reason: `${answered} answered` }));
    const chat = await one<{ handler_at: Date | null; handed_over_at: Date | null }>("SELECT handler_at, handed_over_at FROM inbox_threads WHERE id = $1", [thread.id]);
    const waiting = stillWaiting({ handler: thread.handler, since: chat?.handler_at ?? null, handedOverAt: chat?.handed_over_at ?? null, reason: thread.handoverReason });
    if (!waiting && personInCharge({ handler: thread.handler, since: chat?.handler_at ?? null, times: items.map((i) => new Date(i.createdAt)), quietHours: now.settings.quietHours })) {
      return void (await end({ outcome: "skipped", reason: thread.handedOverAt && thread.handoverReason === ASKED_TO_STOP ? "they asked to stop" : "a person is in this chat" }));
    }

    const page = await pageContext(m.pageId, thread.personName);
    const today = await dailyUse(m.pageId, thread.id, state.mode, dayStart(new Date(), page.tz));
    if (today.page >= now.settings.repliesPerPage) {
      const reason = `its limit of ${now.settings.repliesPerPage} a day`;
      await pause([m.pageId], null, reason);
      return void (await end({ outcome: "skipped", reason: `the Page reached ${reason}` }));
    }

    if (live && !(await assistantTakes(thread.id, thread.handler, waiting))) return void (await end({ outcome: "skipped", reason: "a person is in this chat" }));
    signs = customerSigns({ live, pageId: m.pageId, personId: thread.personId, onChange: () => void recordOpen() });
    const learned = live ? heldEffects(m.pageId, thread.id, thread.personId) : null;
    const sinceWaiting = (steps: PathStep[]) => [waited, ...steps.slice(1)];
    const ordered = live ? inReplyOrder(items, await answersIn(thread.id)) : items;

    const r = await execute({
      ...page,
      graph: workflow.graph,
      items: ordered.map((i) => ({ fromPage: i.fromPage, text: i.text })),
      state: await chatState(m.pageId, thread.id, thread.personId),
      effects: learned?.effects ?? NO_EFFECTS,
      now: new Date(),
      openingLine: today.ever ? "" : now.settings.openingLine,
      waiting,
      repliesToday: today.replies,
      usedToday: today.chat,
      usage,
      what: "Inbox auto-reply",
      signal: AbortSignal.timeout(RUN_MS),
      async onStep(n, before) {
        path = sinceWaiting(before);
        on = { n, since: Date.now() };
        // Checks take milliseconds; only the steps that wait for the AI are worth a write.
        using = n.kind === "agent" || n.kind === "collect" ? [] : null;
        if (!using) return;
        const mine = n.kind === "agent" ? n.config.capabilities : now.signs;
        showing.set(n.id, mine);
        const saved = record(() => saveProgress(runId, n.id, withSigns(path)));
        signs!.start(mine);
        await saved;
      },
      onUse: async (used) => {
        using = used;
        await recordOpen();
      },
    });
    using = null;
    await signs.settled(); // so the log has them, and no late "typing…" stays up after the reply
    const log: RunEnd = { outcome: null, path: sinceWaiting(r.path), label: r.label, why: r.why, reply: r.reply, provider: r.provider, costUsd: r.costUsd, requestIds: r.requestIds };
    // They wrote again while the AI was working: the newer message's run answers both. The cost still counts.
    if (!(await isNewest(m))) return void (await end({ ...log, reply: null }));
    // So did a person, perhaps: their answer stands, and a draft would only be in the way.
    const beaten = whoAnswered(await listItems(thread.id, 40), m.at);
    if (beaten) return void (await end({ ...log, reply: null, outcome: "skipped", reason: `${beaten} answered` }));
    if (live) return void (await answer());
    if (!(await end({ ...log, outcome: r.held ? "not_sent" : r.handedOver ? "handover" : "test", reason: r.held?.reason ?? (r.handedOver ? r.reason : null) }))) return;
    if (r.reply) await saveAssistantDraft(thread.id, r.reply, r.provider, runId, m.at);

    /** On: the reply goes out, or the team gets the chat and the reason. */
    async function answer() {
      const [state, chat] = await Promise.all([getAutomation(m.pageId), getThread(m.threadId)]);
      if (!chat) return;
      if (state.mode !== "on" || state.paused || chat.handler !== "assistant") {
        await signs!.stop();
        const reason = state.paused ? "paused" : state.mode !== "on" ? "switched off" : chat.handler === "person" ? "a person took over" : "the assistant was stopped";
        return void (await end({ ...log, reply: null, outcome: "skipped", reason }));
      }
      if (!r.reply || r.held) await signs!.stop();
      else {
        await record(() => saveProgress(runId!, SENDING, withSigns(log.path!)));
        if (!(await stillOpen(runId!))) return;
        try {
          log.sentMid = await sendAutomatic(chat, runId!, r.reply, r.photoId);
        } catch (e) {
          await signs!.stop();
          const reason = e instanceof AutoSendError ? e.message : "something went wrong in the app";
          await end({ ...log, outcome: "failed", reason });
          await saveAssistantDraft(chat.id, r.reply, r.provider, runId!, m.at);
          if (e instanceof AutoSendError && e.refused && (await refusedInARow(m.pageId, MAX_REFUSED))) await pause([m.pageId], null, `Facebook refused ${MAX_REFUSED} replies in a row`);
          return void (await handOver(chat.id, reason));
        }
      }
      if (!(await end({ ...log, outcome: r.held ? "not_sent" : r.handedOver ? "handover" : "sent", reason: r.held?.reason ?? (r.handedOver ? r.reason : null) }))) return;
      await note(learned!.save());
      if (r.held) await saveAssistantDraft(chat.id, r.reply, r.provider, runId!, m.at);
      if (r.held || r.handedOver) await handOver(chat.id, r.held?.reason ?? r.reason);
    }
  } catch (e) {
    const budget = e instanceof BudgetError;
    if (budget) await pause([m.pageId], null, "this month’s AI budget is used up");
    else console.error("[automation] run failed:", e instanceof Error ? e.message : e);
    // No request left when the budget stopped it. Otherwise it counts, and its cost is unknown unless one was reported.
    const spent = budget && !usage.requestIds.length ? {} : { ...usage, costUsd: usage.costUsd || null };
    const stopped: PathStep = { id: on.n.id, kind: on.n.kind, title: titleOf(on.n), detail: "Stopped here", ms: Date.now() - on.since };
    using = null;
    await end({ outcome: "failed", path: [...path.filter((p) => p.id !== on.n.id), stopped], reason: budget ? "the AI budget is used up" : failure(e), ...spent });
    if (!live) return;
    await signs?.stop();
    // When they wrote again, that message has a run of its own.
    if (await isNewest(m)) await handOver(m.threadId, budget ? "the AI budget is used up" : "the assistant couldn’t answer");
  }
}

/** The customer's newest message answers for the ones before it. */
async function isNewest(m: StoredMessage): Promise<boolean> {
  const r = await one<{ fb_id: string }>("SELECT fb_id FROM inbox_items WHERE thread_id = $1 AND NOT from_page ORDER BY created_at DESC, fb_id DESC LIMIT 1", [m.threadId]);
  return r?.fb_id === m.mid;
}

function failure(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  // Our own messages are written for people; anything else (a database error) is not.
  return e instanceof Error && "status" in e ? `the AI didn’t answer. ${message}` : "something went wrong in the app";
}
