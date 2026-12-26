import { z } from "zod";
import { AiError, getProvider } from "../ai/providers.js";
import { getPageSettings } from "../pageSettings.js";
import { listItems, saveDraft, type Item, type Thread } from "./store.js";
import { friendlyError, InboxError } from "./sync.js";
import { LIMITS } from "./text.js";
import { buildReadPrompt, buildWritePrompt, hasWords, isTheirWords, READING_LANGUAGE } from "./translatePrompt.js";

/**
 * Translation in the Inbox: a person's message for the team to read (never stored), and the team's draft into the
 * person's language (saved as the draft, like an AI rewrite). Nothing is sent from here.
 */

const Translation = z.object({ language: z.string(), text: z.string().min(1).max(20_000) });

async function ask(thread: Thread, prompts: { system: string; prompt: string }, stop?: AbortSignal) {
  const provider = await getProvider("Inbox translation", await getPageSettings(thread.pageId), thread.pageId);
  let costUsd: number | null = null;
  try {
    const r = await provider.generateJson({
      ...prompts,
      schema: Translation,
      effort: "low",
      signal: stop,
      onCost: (usd) => {
        if (usd !== null) costUsd = (costUsd ?? 0) + usd;
      },
    });
    if (stop?.aborted) throw new Error("stopped");
    const text = r.text.trim();
    if (!text) throw new AiError("The AI returned an empty translation. Try again.");
    const language = r.language.replace(/\s+/g, " ").trim().slice(0, 60);
    return { text, language, provider: provider.label, costUsd: costUsd as number | null };
  } catch (e) {
    if (stop?.aborted) throw new InboxError("Stopped · nothing kept", 499);
    throw e instanceof AiError || (e as { status?: unknown })?.status ? e : new InboxError(`Couldn't translate: ${friendlyError(e)}`, 502);
  }
}

/** Free: refuses what can't be translated before the daily AI limit is touched. */
export function checkReadable(item: Pick<Item, "fromPage" | "text" | "attachments">) {
  if (item.fromPage) throw new InboxError("This is the Page's own message.", 400);
  if (!isTheirWords(item)) throw new InboxError("There are no words to translate here.", 409);
  if (item.text.length > LIMITS.comment) throw new InboxError("This message is too long to translate.", 409);
}

const plain = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** `same`: it was in the team's language already, so there is nothing to show. */
export async function translateMessage(thread: Thread, text: string, stop?: AbortSignal) {
  const r = await ask(thread, buildReadPrompt(text), stop);
  return { ...r, same: plain(r.language) === plain(READING_LANGUAGE) || plain(r.text) === plain(text) };
}

/** Free: the person's own messages, which show the language to write in. */
export async function theirWriting(thread: Thread, draft: string): Promise<string[]> {
  if (!hasWords(draft)) throw new InboxError("There are no words to translate here.", 409);
  const words = (await listItems(thread.id)).filter(isTheirWords);
  // Others may answer in a public comment thread; the reply is for the person who started it.
  const own = thread.kind === "comment" && thread.personName ? words.filter((i) => i.senderName === thread.personName) : words;
  const from = own.length ? own : words;
  if (!from.length) throw new InboxError("They haven't written any words yet, so their language isn't known.", 409);
  return from.map((i) => i.text);
}

export async function translateDraft(thread: Thread, userId: string, draft: string, theirs: string[], stop?: AbortSignal) {
  const r = await ask(thread, buildWritePrompt(draft, theirs), stop);
  const max = thread.kind === "message" ? LIMITS.message : LIMITS.comment;
  if (r.text.length > max) throw new InboxError(`The translation is ${r.text.length.toLocaleString("en-US")} characters and the limit is ${max.toLocaleString("en-US")}. Shorten the reply and try again.`, 422);
  if (r.text === draft.trim()) return { ...r, draft: null };
  return { ...r, draft: await saveDraft(thread.id, r.text, userId, r.provider) };
}
