import { setTimeout as sleep } from "node:timers/promises";
import { one } from "../db.js";
import { clearAssistantDraft, getThread, listItems, saveAssistantDraft, type Item, type StoredMessage } from "../inbox/store.js";
import { windowLeftMs } from "../inbox/text.js";
import { BudgetError } from "../spend/spend.js";
import { titleOf, type Node } from "./graph.js";
import { chatState, NO_EFFECTS, pageContext } from "./context.js";
import { execute, newUsage } from "./execute.js";
import { personInCharge } from "./handover.js";
import { SETTLE_MS } from "./settings.js";
import { claimRun, dailyUse, dayStart, finishRun, getAutomation, liveWorkflow, pause, saveProgress, type RunEnd } from "./store.js";
import { saveSnapshot } from "./snapshot.js";
import type { PathStep } from "./walk.js";

/**
 * One automatic answer to one customer message, started from the webhook after Meta has its reply.
 *
 * Only Test is built: the workflow runs on the real message, and what it would have said is saved as the chat's draft
 * and logged. Nothing else is written: not the chat's tags or quote, nor the notes on the person. Nothing here sends to
 * Facebook, and a Page can't be switched On (see setMode).
 */

/** The whole run, AI included. Well inside the function's 300 seconds. */
const RUN_MS = 100_000;

export async function handleMessage(m: StoredMessage, o: { settleMs?: number } = {}): Promise<void> {
  const state = await getAutomation(m.pageId);
  if (state.mode !== "test" || state.paused) return;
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
  const end = (e: RunEnd) => finishRun(runId, { workflowId: workflow.id, path, ...e });
  /** The log is worth less than the answer: a problem here never stops a run. */
  const note = (what: Promise<unknown>) => what.catch((e: unknown) => console.error("[automation] run not fully logged:", e instanceof Error ? e.message : e));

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
    const answered = whoAnswered(items, m);
    if (answered) return void (await end({ outcome: "skipped", reason: `${answered} answered` }));
    const chat = await one<{ handler_at: Date | null }>("SELECT handler_at FROM inbox_threads WHERE id = $1", [thread.id]);
    if (personInCharge({ handler: thread.handler, since: chat?.handler_at ?? null, times: items.map((i) => new Date(i.createdAt)), quietHours: now.settings.quietHours })) {
      return void (await end({ outcome: "skipped", reason: "a person is in this chat" }));
    }

    const page = await pageContext(m.pageId, thread.personName);
    const today = await dailyUse(m.pageId, thread.id, state.mode, dayStart(new Date(), page.tz));
    if (today.page >= now.settings.repliesPerPage) {
      const reason = `its limit of ${now.settings.repliesPerPage} a day`;
      await pause([m.pageId], null, reason);
      return void (await end({ outcome: "skipped", reason: `the Page reached ${reason}` }));
    }

    const r = await execute({
      ...page,
      graph: workflow.graph,
      items: items.map((i) => ({ fromPage: i.fromPage, text: i.text })),
      state: await chatState(m.pageId, thread.id, thread.personId),
      effects: NO_EFFECTS,
      now: new Date(),
      openingLine: today.ever ? "" : now.settings.openingLine,
      repliesToday: today.replies,
      usedToday: today.chat,
      usage,
      what: "Inbox auto-reply",
      signal: AbortSignal.timeout(RUN_MS),
      async onStep(n, before) {
        path = [waited, ...before.slice(1)];
        on = { n, since: Date.now() };
        // Checks take milliseconds; only the steps that wait for the AI are worth a write.
        if (n.kind === "agent" || n.kind === "collect") await note(saveProgress(runId, n.id, path));
      },
    });
    const log: RunEnd = { outcome: null, path: [waited, ...r.path.slice(1)], label: r.label, why: r.why, reply: r.reply, provider: r.provider, costUsd: r.costUsd, requestIds: r.requestIds };
    // They wrote again while the AI was working: the newer message's run answers both. The cost still counts.
    if (!(await isNewest(m))) return void (await end({ ...log, reply: null }));
    // So did a person, perhaps: their answer stands, and a draft would only be in the way.
    const beaten = whoAnswered(await listItems(thread.id, 40), m);
    if (beaten) return void (await end({ ...log, reply: null, outcome: "skipped", reason: `${beaten} answered` }));
    if (!(await end({ ...log, outcome: r.held ? "not_sent" : r.handedOver ? "handover" : "test", reason: r.held?.reason ?? (r.handedOver ? r.reason : null) }))) return;
    if (r.reply) await saveAssistantDraft(thread.id, r.reply, r.provider, runId, m.at);
  } catch (e) {
    const budget = e instanceof BudgetError;
    if (budget) await pause([m.pageId], null, "this month’s AI budget is used up");
    else console.error("[automation] run failed:", e instanceof Error ? e.message : e);
    // No request left when the budget stopped it. Otherwise it counts, and its cost is unknown unless one was reported.
    const spent = budget && !usage.requestIds.length ? {} : { ...usage, costUsd: usage.costUsd || null };
    const stopped: PathStep = { id: on.n.id, kind: on.n.kind, title: titleOf(on.n), detail: "Stopped here", ms: Date.now() - on.since };
    await end({ outcome: "failed", path: [...path.filter((p) => p.id !== on.n.id), stopped], reason: budget ? "the AI budget is used up" : failure(e), ...spent });
  }
}

/** Who on the Page's side has written since the customer's message; null when nobody has. */
function whoAnswered(items: Item[], m: StoredMessage): string | null {
  const i = items.find((x) => x.fromPage && Date.parse(x.createdAt) >= m.at.getTime());
  return i ? i.sentByName || "a person" : null;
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
