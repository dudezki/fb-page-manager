import { z } from "zod";
import type { AgentConfig, Capability } from "./graph.js";
import { usesOf } from "./prompt.js";

/**
 * What an Agent step can do besides writing. Each one is limited to this chat and this Page: it can't message anyone
 * else, read other chats or change a setting, whatever a customer writes.
 */

/** Everything a workflow knows about one chat. The Playground fills it from what was typed there. */
export interface ChatState {
  notes: string;
  tags: string[];
  quote: Record<string, string>;
}

/**
 * Where changes to the chat go. A note is one line to add: the notes a run knows were read when it started, so writing
 * them back whole would undo what a person saved since.
 */
export interface ChatEffects {
  saveQuote(quote: Record<string, string>): Promise<void>;
  addNote(line: string): Promise<void>;
  addTag(tag: string): Promise<void>;
}

export interface CapabilityContext {
  state: ChatState;
  effects: ChatEffects;
  savedReplies: { id: string; name: string; text: string }[];
  /** Read only when asked for: it is a call to Facebook. */
  pageData(): Promise<string>;
  findPhotos(words: string): Promise<{ id: string; about: string }[]>;
}

export const Call = z.object({ use: z.string(), text: z.string(), details: z.array(z.object({ name: z.string(), value: z.string() })) });
export type Call = z.infer<typeof Call>;

/** What was used, for the log and the Playground. */
export interface Used {
  read: Set<string>;
  sources: Set<string>;
  quoteSaved: boolean;
  noted: number;
  tagged: string[];
  photoId: string | null;
  photosOffered: Set<string>;
  /** Text it was given: a price in the reply must be in one of these. */
  given: string[];
  /** Each capability once, in the order it was first used. */
  order: Capability[];
  /** Told about each as it is first used, so the run can be watched. */
  onUse?(order: Capability[]): Promise<void>;
}
export const nothingUsed = (onUse?: Used["onUse"]): Used => ({ order: [], onUse, read: new Set(), sources: new Set(), quoteSaved: false, noted: 0, tagged: [], photoId: null, photosOffered: new Set(), given: [] });

export const NOTES_MAX = 2000;
const MAX_NOTE = 160;
const MAX_TAGS = 10;
/** Contact details don't belong in notes, whatever the model writes. */
const CONTACT = /[\w.+-]+@[\w-]+\.\w|https?:\/\/|(?:\d[\s().-]?){7,}/i;
const oneLine = (s: string) => s.replace(/\s+/g, " ").replace(/^[\s•*-]+/, "").trim();

export async function addNote(ctx: Pick<CapabilityContext, "state" | "effects">, raw: string, max = MAX_NOTE): Promise<boolean> {
  const text = oneLine(raw).slice(0, max);
  const lines = ctx.state.notes.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!text || CONTACT.test(text) || lines.some((l) => oneLine(l).toLowerCase() === text.toLowerCase())) return false;
  const next = [...lines, `• ${text}`].join("\n");
  if (next.length > NOTES_MAX) return false;
  ctx.state.notes = next;
  await ctx.effects.addNote(`• ${text}`);
  return true;
}

export async function addTag(ctx: Pick<CapabilityContext, "state" | "effects">, raw: string): Promise<boolean> {
  const tag = oneLine(raw).slice(0, 30);
  if (!tag || ctx.state.tags.length >= MAX_TAGS || ctx.state.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return false;
  ctx.state.tags = [...ctx.state.tags, tag];
  await ctx.effects.addTag(tag);
  return true;
}

/** "Quote: 50 iced lattes, Saturday, Quezon City, mobile number given". A phone number stays in the chat, not in the notes. */
export const quoteSummary = (quote: Record<string, string>, order: string[]) =>
  `Quote: ${Object.entries(quote)
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([name, value]) => (CONTACT.test(value) ? `${name.toLowerCase()} given` : value))
    .join(", ")}`;

async function using(used: Used, c: Capability) {
  if (used.order.includes(c)) return;
  used.order.push(c);
  await used.onUse?.([...used.order]);
}

/** Runs one call. Returns what the model gets back, or null when there is nothing to read. */
export async function runCall(call: Call, config: Pick<AgentConfig, "capabilities" | "details">, ctx: CapabilityContext, used: Used): Promise<string | null> {
  if (!usesOf(config.capabilities).includes(call.use)) return `${call.use}: you don't have this capability.`;
  switch (call.use) {
    case "read_saved_replies": {
      used.read.add("savedReplies");
      await using(used, "savedReplies");
      const text = ctx.savedReplies.map((r) => `- ${r.name}: ${r.text.replace(/\s+/g, " ").trim()}`).join("\n").slice(0, 12_000);
      used.given.push(text);
      return `read_saved_replies:\n${text || "The Page has no saved replies."}`;
    }
    case "read_page_data": {
      used.read.add("pageData");
      await using(used, "pageData");
      const text = await ctx.pageData();
      used.given.push(text);
      return `read_page_data:\n${text || "Nothing is known about the Page."}`;
    }
    case "save_quote_details": {
      const next = { ...ctx.state.quote };
      for (const d of call.details) {
        const name = config.details.find((x) => x.toLowerCase() === d.name.trim().toLowerCase());
        const value = oneLine(d.value).slice(0, 200);
        if (name && value) next[name] = value;
      }
      if (JSON.stringify(next) !== JSON.stringify(ctx.state.quote)) {
        ctx.state.quote = next;
        used.quoteSaved = true;
        await using(used, "quote");
        await ctx.effects.saveQuote(next);
      }
      return null;
    }
    case "find_photos": {
      await using(used, "photo");
      const list = await ctx.findPhotos(oneLine(call.text).slice(0, 80));
      for (const p of list) used.photosOffered.add(p.id);
      return `find_photos:\n${list.map((p) => `- ${p.id}: ${p.about}`).join("\n") || "No photo matches."}`;
    }
    case "send_photo":
      if (!used.photosOffered.has(call.text.trim())) return "send_photo: that is not an id from find_photos.";
      used.photoId = call.text.trim();
      return null;
    case "write_note":
      if (used.noted < 3 && (await addNote(ctx, call.text))) {
        used.noted++;
        await using(used, "note");
      }
      return null;
    case "tag_chat":
      if (await addTag(ctx, call.text)) {
        used.tagged.push(oneLine(call.text).slice(0, 30));
        await using(used, "tag");
      }
      return null;
    default:
      return null;
  }
}

/** "Used: Answer from saved replies (“Price list”) · Collect quote details (2 of 5: item, quantity)". */
export function describeUsed(used: Used, details: string[], quote: Record<string, string>): string {
  const names = [...used.sources];
  const known = details.filter((d) => quote[d]);
  const parts = [
    used.read.has("savedReplies") ? `Answer from saved replies${names.length ? ` (${names.map((n) => `“${n}”`).join(", ")})` : ""}` : "",
    used.read.has("pageData") ? "Answer from Page data" : "",
    used.quoteSaved ? `Collect quote details (${known.length} of ${details.length}: ${known.map((d) => d.toLowerCase()).join(", ")})` : "",
    used.photoId ? "Send a photo from Assets" : "",
    used.noted ? "Write a note on the customer" : "",
    used.tagged.length ? `Tag the chat (${used.tagged.join(", ")})` : "",
  ].filter(Boolean);
  return parts.length ? `Used: ${parts.join(" · ")}` : "Used no capability";
}

export function usedLabel(used: Used): string {
  if (used.quoteSaved) return "quote details";
  if (used.sources.size || used.read.has("savedReplies")) return "saved reply";
  if (used.read.has("pageData")) return "Page data";
  return "";
}
