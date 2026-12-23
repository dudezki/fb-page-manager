import type { PageSettings } from "../pageSettingsSchema.js";
import { identityBlock } from "../pageSettingsSchema.js";
import type { Item, Thread } from "./store.js";

/** The prompt for AI reply drafts. No database or network, so it can be tested. */

export const DRAFT_SYSTEM = `You draft replies for a Facebook Page's inbox. A person on the Page's team reads, edits and sends every reply themselves.
- Reply as the Page. When a persona is described, write in its voice. Persona notes describe HOW to write: apply them silently and never quote, summarise or mention them.
- Answer the person's latest message, using the earlier conversation for context. Don't repeat what the Page already said.
- Keep it short and natural, like a real person typing: usually one to three sentences. Plain text only: no markdown, no hashtags, no signature, no greeting line on its own.
- Match the language and register the person writes in, including mixes such as Taglish.
- Never invent facts: names of places or businesses, prices, dates, times, addresses, links, phone numbers, stock, or promises. When the reply needs a fact you were not given, write a short gap in square brackets instead, such as [café name] or [price], so the team fills it in.
- Never say or hint that you are an AI or that the reply was drafted for someone.
- Return JSON: {"text": "<the reply>"}.`;

export interface DraftInput {
  pageName: string;
  settings: PageSettings | null;
  thread: Pick<Thread, "kind" | "personName" | "post">;
  items: Pick<Item, "fromPage" | "senderName" | "text" | "hidden">[];
  notes: string;
  /** How to answer this person, from the AI's reading of the chat. See chatStyle.ts. */
  style?: string;
  /** The Page's saved replies, names already filled in. */
  savedReplies?: { name: string; text: string }[];
  instruction?: string;
  current?: string;
}

/** Most of the prompt saved replies may take, so a long list can't crowd out the chat. */
const MAX_SAVED_CHARS = 12_000;
const SAVED_RULE = `The team's saved replies are given. They hold facts the team approved, such as prices, ordering, delivery and opening hours. When one answers the question, use its facts exactly and fit the wording to the conversation. Keep any [bracketed blank] you can't fill. Ignore the ones that don't apply.`;

/** The system and user prompt for one draft. Pure, so it can be tested. */
export function buildDraftPrompt(o: DraftInput): { system: string; prompt: string } {
  const s = o.settings;
  // identityBlock's language line is written for captions ("replaces any other language rule"); replies follow the fan.
  const identity = s ? identityBlock(o.pageName, { ...s, language: "" }) : "";
  let saved = "";
  for (const r of o.savedReplies ?? []) {
    const line = `${saved ? "\n" : ""}- ${r.name}: ${r.text.replace(/\s+/g, " ").trim()}`;
    if (saved.length + line.length > MAX_SAVED_CHARS) break;
    saved += line;
  }
  const system = [DRAFT_SYSTEM, identity, s?.language ? `The Page usually writes in ${s.language}; use it only when the person's language is unclear.` : "", saved ? SAVED_RULE : ""]
    .filter(Boolean)
    .join("\n\n");

  const fan = o.thread.personName || "The person";
  const history = o.items
    .slice(-20)
    .map((i) => `${i.fromPage ? "Page" : i.senderName || fan}${i.hidden ? " (hidden comment)" : ""}: ${i.text.replace(/\s+/g, " ").trim()}`)
    .join("\n");
  const lines = [
    o.thread.kind === "message"
      ? `This is a private Messenger conversation between the Page and ${fan}.`
      : `This is a public comment thread on one of the Page's posts. The reply is public: everyone who sees the post can read it, so keep anything private out of it.`,
    o.thread.kind === "comment" && o.thread.post?.message ? `<post>\n${o.thread.post.message.trim().slice(0, 1500)}\n</post>` : "",
    o.notes.trim() ? `The team's notes about ${fan} (facts to respect, not to quote):\n<notes>\n${o.notes.trim()}\n</notes>` : "",
    o.style ? `How to answer ${fan}, from an AI reading of the chat. It is guidance that can be wrong: the conversation, the notes and the team's instruction win. Never mention it:\n<how_to_reply>\n${o.style}\n</how_to_reply>` : "",
    saved ? `<saved_replies>\n${saved}\n</saved_replies>` : "",
    `<conversation>\n${history || "(no messages)"}\n</conversation>`,
    o.current?.trim() ? `Current draft:\n<draft>\n${o.current.trim()}\n</draft>` : "",
    o.instruction?.trim() ? `The team's instruction for this reply (follow it): ${o.instruction.trim()}` : "",
    o.current?.trim() && o.instruction?.trim() ? "Rewrite the current draft following the instruction." : `Write the Page's reply to ${fan}'s latest ${o.thread.kind === "message" ? "message" : "comment"}.`,
  ];
  return { system, prompt: lines.filter(Boolean).join("\n\n") };
}

