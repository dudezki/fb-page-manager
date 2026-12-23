import { z } from "zod";
import { AiError, getProvider } from "../ai/providers.js";
import { getPage } from "../facebook/pages.js";
import { getPageSettings, timezoneFor } from "../pageSettings.js";
import { buildInsightPrompt, INSIGHT_LIMITS, mergeInsight } from "./insightPrompt.js";
import { StyleAnswer, toStored, MIN_STYLE_MESSAGES } from "./chatStyle.js";
import { chatStyleState, getChatStyle, getNotes, insightState, personHistory, saveChatStyle, type Thread } from "./store.js";
import { friendlyError, InboxError } from "./sync.js";
import { LIMITS } from "./text.js";

/**
 * "Read the chat": one AI request that describes how a person chats (saved at once, see chatStyle.ts) and proposes notes
 * about them. The notes change only when someone presses Keep.
 */

const Insight = z.object({ add: z.array(z.string()), remove: z.array(z.number().int()) });
const InsightWithStyle = Insight.extend({ style: StyleAnswer });
/** Fewer messages than this from the person say too little to learn from. */
const MIN_MESSAGES = 3;

/** What the AI would read. Free, and checked before the daily AI limit is touched. */
export async function insightInput(thread: Thread) {
  if (!thread.personId) throw new InboxError("Facebook didn't say who this is, so notes can't be kept for them.", 409);
  const [notes, state, saved, all] = await Promise.all([getNotes(thread.pageId, thread.personId), insightState(thread.pageId, thread.personId), getChatStyle(thread.pageId, thread.personId), personHistory(thread.pageId, thread.personId, INSIGHT_LIMITS.history)]);
  const theirs = all.filter((i) => !i.fromPage).length;
  if (theirs < MIN_MESSAGES) throw new InboxError("Not enough here yet. Try again after a few more messages.", 409);
  // After a first reading only what is new is read, with a few earlier messages so it makes sense. Emptied notes start over.
  const firstNew = state.readAt && notes.trim() ? all.findIndex((i) => i.createdAt > state.readAt!) : 0;
  const readThrough = all.at(-1)!.createdAt;
  if (theirs >= MIN_STYLE_MESSAGES) {
    // How someone chats shows over the whole conversation, so all of it is read; the notes still come from what is new.
    if (saved && !all.some((i) => !i.fromPage && i.createdAt > saved.readAt)) throw new InboxError("Nothing new since the AI last read this chat.", 409);
    return { notes, items: all, newFrom: firstNew < 0 ? all.length : firstNew, style: true, read: all.length, readThrough };
  }
  if (firstNew < 0) throw new InboxError("Nothing new since the AI last read this chat.", 409);
  return { notes, items: all.slice(Math.max(0, firstNew - INSIGHT_LIMITS.context)), newFrom: 0, style: false, read: all.length - firstNew, readThrough };
}

export async function readInsight(thread: Thread, input: Awaited<ReturnType<typeof insightInput>>, stop?: AbortSignal) {
  const [page, settings, timezone] = await Promise.all([getPage(thread.pageId), getPageSettings(thread.pageId), timezoneFor(thread.pageId)]);
  const provider = await getProvider("Inbox insight", settings, thread.pageId);
  let costUsd: number | null = null;
  try {
    const r = await provider.generateJson({
      ...buildInsightPrompt({ personName: thread.personName, pageName: page?.name ?? "", notes: input.notes, items: input.items, newFrom: input.newFrom, style: input.style, timezone }),
      schema: input.style ? InsightWithStyle : Insight,
      effort: "low",
      signal: stop,
      onCost: (usd) => {
        if (usd !== null) costUsd = (costUsd ?? 0) + usd;
      },
    });
    if (stop?.aborted) throw new Error("stopped");
    if ("style" in r) await saveChatStyle(thread.pageId, thread.personId, toStored(r.style as StyleAnswer, input.items), input.readThrough);
    const chatStyle = await chatStyleState(thread.pageId, thread.personId, timezone);
    return { ...mergeInsight(input.notes, r, LIMITS.notes), chatStyle, read: input.read, readThrough: input.readThrough, provider: provider.label, costUsd: costUsd as number | null };
  } catch (e) {
    if (stop?.aborted) throw new InboxError("Stopped · nothing kept", 499);
    throw e instanceof AiError || (e as { status?: unknown })?.status ? e : new InboxError(`Couldn't read the chat: ${friendlyError(e)}`, 502);
  }
}
