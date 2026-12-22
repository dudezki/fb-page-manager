import { z } from "zod";
import { AiError, getProvider } from "../ai/providers.js";
import { getPage } from "../facebook/pages.js";
import { getPageSettings, timezoneFor } from "../pageSettings.js";
import { buildInsightPrompt, INSIGHT_LIMITS, mergeInsight } from "./insightPrompt.js";
import { getNotes, insightState, personHistory, type Thread } from "./store.js";
import { friendlyError, InboxError } from "./sync.js";
import { LIMITS } from "./text.js";

/** "Read the chat": the AI proposes notes about a person. Nothing is saved here: the notes change only when someone presses Keep. */

const Insight = z.object({ add: z.array(z.string()), remove: z.array(z.number().int()) });
/** Fewer messages than this from the person say too little to learn from. */
const MIN_MESSAGES = 3;

/** What the AI would read. Free, and checked before the daily AI limit is touched. */
export async function insightInput(thread: Thread) {
  if (!thread.personId) throw new InboxError("Facebook didn't say who this is, so notes can't be kept for them.", 409);
  const [notes, state, all] = await Promise.all([getNotes(thread.pageId, thread.personId), insightState(thread.pageId, thread.personId), personHistory(thread.pageId, thread.personId, INSIGHT_LIMITS.history)]);
  if (all.filter((i) => !i.fromPage).length < MIN_MESSAGES) throw new InboxError("Not enough here yet. Try again after a few more messages.", 409);
  // After a first reading only what is new is read, with a few earlier messages so it makes sense. Emptied notes start over.
  const firstNew = state.readAt && notes.trim() ? all.findIndex((i) => i.createdAt > state.readAt!) : 0;
  if (firstNew < 0) throw new InboxError("Nothing new since the AI last read this chat.", 409);
  return { notes, items: all.slice(Math.max(0, firstNew - INSIGHT_LIMITS.context)), read: all.length - firstNew, readThrough: all.at(-1)!.createdAt };
}

export async function readInsight(thread: Thread, input: Awaited<ReturnType<typeof insightInput>>, stop?: AbortSignal) {
  const [page, settings, timezone] = await Promise.all([getPage(thread.pageId), getPageSettings(thread.pageId), timezoneFor(thread.pageId)]);
  const provider = await getProvider("Inbox insight", settings, thread.pageId);
  let costUsd: number | null = null;
  try {
    const r = await provider.generateJson({
      ...buildInsightPrompt({ personName: thread.personName, pageName: page?.name ?? "", notes: input.notes, items: input.items, timezone }),
      schema: Insight,
      effort: "low",
      signal: stop,
      onCost: (usd) => {
        if (usd !== null) costUsd = (costUsd ?? 0) + usd;
      },
    });
    if (stop?.aborted) throw new Error("stopped");
    return { ...mergeInsight(input.notes, r, LIMITS.notes), read: input.read, readThrough: input.readThrough, provider: provider.label, costUsd: costUsd as number | null };
  } catch (e) {
    if (stop?.aborted) throw new InboxError("Stopped · your notes are unchanged", 499);
    throw e instanceof AiError || (e as { status?: unknown })?.status ? e : new InboxError(`Couldn't read the chat: ${friendlyError(e)}`, 502);
  }
}
