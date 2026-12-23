import { z } from "zod";
import { AiError, getProvider } from "../ai/providers.js";
import { getPage } from "../facebook/pages.js";
import { getPageSettings } from "../pageSettings.js";
import { buildDraftPrompt } from "./draftPrompt.js";
import { leaksPersonaNotes } from "../studio/captionCheck.js";
import { listSavedReplies } from "./savedReplies.js";
import { styleForDraft } from "./chatStyle.js";
import { getChatStyle, getNotes, listItems, saveDraft, type Thread } from "./store.js";
import { friendlyError, InboxError } from "./sync.js";
import { fillReply, LIMITS } from "./text.js";

/** AI reply drafts. The draft is saved for the person to edit; it is never sent from here. */

const DraftReply = z.object({ text: z.string().min(1).max(4000) });

/** Everything a draft reads. How someone chats in private stays out of public comment replies. */
async function context(thread: Thread) {
  const [page, settings, items, notes, chatStyle, replies] = await Promise.all([
    getPage(thread.pageId),
    getPageSettings(thread.pageId),
    listItems(thread.id, 20),
    getNotes(thread.pageId, thread.personId),
    getChatStyle(thread.pageId, thread.personId),
    listSavedReplies(thread.pageId),
  ]);
  return { page, settings, items, notes, style: thread.kind === "message" ? styleForDraft(chatStyle?.style ?? null) : "", savedReplies: replies.map((r) => ({ name: r.name, text: fillReply(r.text, { person: thread.personName, page: page?.name ?? "" }) })) };
}

/** Drafts a reply with the Page's AI provider and saves it as the thread's draft. */
export async function draftReply(thread: Thread, userId: string, o: { instruction?: string; current?: string }, stop?: AbortSignal) {
  const { page, settings, items, notes, style, savedReplies } = await context(thread);
  if (!items.some((i) => !i.fromPage)) throw new InboxError("There's nothing to reply to in this thread yet.", 409);
  const provider = await getProvider("Inbox reply", settings, thread.pageId);
  const { system, prompt } = buildDraftPrompt({ pageName: page?.name ?? "", settings, thread, items, notes, style, savedReplies, ...o });
  const max = thread.kind === "message" ? LIMITS.message : LIMITS.comment;
  let text: string;
  try {
    let r = await provider.generateJson({ system, prompt, schema: DraftReply, effort: "low", signal: stop });
    if (settings?.persona && leaksPersonaNotes(r.text, [settings.persona])) {
      r = await provider.generateJson({
        system,
        prompt: `${prompt}\n\nYour last reply copied the persona notes or used formatting:\n${r.text}\n\nWrite it again in plain text, following the voice without mentioning it.`,
        schema: DraftReply,
        effort: "low",
        signal: stop,
      });
    }
    text = r.text.trim().slice(0, max);
  } catch (e) {
    if (stop?.aborted) throw new InboxError("Stopped · nothing kept", 499);
    throw e instanceof AiError ? e : new InboxError(`Couldn't draft the reply: ${friendlyError(e)}`, 502);
  }
  if (stop?.aborted) throw new InboxError("Stopped · nothing kept", 499);
  const draft = await saveDraft(thread.id, text, userId, provider.label);
  return { text, provider: provider.label, draft };
}

/** The exact prompt a draft would use, for "Show prompt". No AI call, nothing saved. */
export async function draftPromptPreview(thread: Thread, o: { instruction?: string; current?: string }) {
  const { page, settings, items, notes, style, savedReplies } = await context(thread);
  const provider = await getProvider("Inbox reply", settings, thread.pageId);
  return { ...buildDraftPrompt({ pageName: page?.name ?? "", settings, thread, items, notes, style, savedReplies, ...o }), provider: provider.label };
}
