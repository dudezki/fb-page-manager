import { z } from "zod";
import type { HistoryItem } from "./store.js";

/**
 * "Chat psychology" (Figma 65): how a person chats with the Page, as five bars with the messages behind them, and tips
 * for answering. It describes the conversation, never the person's mind: no diagnosis, no weak spots, no spending. The
 * AI reads four bars; interest is counted. Pure, so it can be tested.
 */

/** Fewer messages than this from the person are too few to describe how they chat. */
export const MIN_STYLE_MESSAGES = 10;
const MAX_TIPS = 3;
const LINE = 140;

/** The words are ours, so a level always reads the same and the AI can't label anyone. */
const TRAITS = {
  warmth: { label: "Warmth", words: ["Distant", "Reserved", "Friendly", "Warm", "Very warm"] },
  openness: { label: "Openness", words: ["Very private", "Shares little", "Shares some", "Shares a lot", "Very open"] },
  playfulness: { label: "Playfulness", words: ["Serious", "Mostly serious", "A bit of both", "Playful", "Very playful"] },
  directness: { label: "Directness", words: ["Rarely says it", "Hints, rarely asks", "Sometimes asks", "Asks directly", "Very direct"] },
} as const;
type TraitKey = keyof typeof TRAITS;
const KEYS = Object.keys(TRAITS) as TraitKey[];
const INTEREST = ["Quiet lately", "Writes now and then", "Writes some days", "Writes most days", "Writes almost daily"];

const Trait = z.object({ level: z.number(), why: z.string(), messages: z.array(z.number()) });
export const StyleAnswer = z.object({
  mayBeUnder18: z.boolean(),
  warmth: Trait,
  openness: Trait,
  playfulness: Trait,
  directness: Trait,
  tips: z.array(z.string()),
  care: z.enum(["none", "low", "attached"]),
});
export type StyleAnswer = z.infer<typeof StyleAnswer>;

export const STYLE_SYSTEM = `The "style" part describes how the person chats with the Page, so the team can answer them well. Read every message, old and new.
"style": {"mayBeUnder18": <true or false>, "warmth": T, "openness": T, "playfulness": T, "directness": T, "tips": ["<tip>", ...], "care": "none" | "low" | "attached"}
Each T is {"level": <1 to 5>, "why": "<what they do in the chat, one short sentence in English>", "messages": [<the # numbers of their messages that show it>]}.
- warmth: 1 distant, 5 very warm. openness: 1 shares nothing about themselves, 5 shares a lot. playfulness: 1 serious, 5 jokes and teases. directness: 1 never says what they want, 5 asks plainly.
- Judge only how they write here, and put the clearest message first. When the messages don't show a trait, give an empty "messages" list.
- tips: up to 3 short tips in English on how to answer them: tone, length, what to ask, what to pick up on. Tips help the team be kind, clear and relevant. Never suggest pressure, guilt, flattery to get something, using their feelings, or ways to make them spend or stay longer.
- care: "low" when their recent messages sound sad, hopeless or overwhelmed; "attached" when they seem to depend on the Page or treat it as a close relationship; otherwise "none".
- mayBeUnder18: true when anything suggests they are or may be a child. Then use level 1, empty lists and no tips.
Never describe or hint at: a diagnosis or personality type; loneliness, weakness or how easily they are persuaded; money or what they might spend; health, religion, politics, ethnicity or sexuality.`;

export type Care = StyleAnswer["care"];
export interface StoredTrait {
  key: TraitKey;
  level: number;
  why: string;
  /** Our ids of the messages behind it, clearest first. The text is looked up when shown, so a removed message is gone here too. */
  items: string[];
}
export interface StoredStyle {
  /** The AI thought the person may be a child, so nothing about them was kept. */
  withheld: boolean;
  traits: StoredTrait[];
  tips: string[];
  care: Care;
}

/** A second guard behind the prompt: lines with contact details or words about someone's mind, weak spots or money are dropped. */
const OFF_LIMITS =
  /[\w.+-]+@[\w-]+\.\w|https?:\/\/|(?:\d[\s().-]?){7,}|\b(?:lonel|vulnerab|insecur|gullib|naive|desperat|persuad|manipulat|exploit|depress|anxi|bipolar|narciss|autis|adhd|disorder|diagnos|introver|extrover|personality type|suicid|spend(?:s|ing)? (?:money|more)|afford|wealth|upsell|religio|politic|sexual)/i;
const line = (s: string) => {
  const text = s.replace(/\s+/g, " ").replace(/^[\s•*-]+/, "").trim().slice(0, LINE);
  return OFF_LIMITS.test(text) ? "" : text;
};

/** The person's messages in the order they were numbered for the AI: #1 is the first. */
export const numbered = (items: HistoryItem[]) => items.filter((i) => !i.fromPage);

/** Turns the AI's answer into what is kept. A bar without a real message behind it is left out. */
export function toStored(a: StyleAnswer, items: HistoryItem[]): StoredStyle {
  if (a.mayBeUnder18) return { withheld: true, traits: [], tips: [], care: "none" };
  const theirs = numbered(items);
  const traits = KEYS.flatMap((key): StoredTrait[] => {
    const ids = [...new Set(a[key].messages.map((n) => theirs[n - 1]?.id).filter((id): id is string => !!id))];
    return ids.length ? [{ key, level: Math.min(5, Math.max(1, Math.round(a[key].level))), why: line(a[key].why), items: ids.slice(0, 50) }] : [];
  });
  return { withheld: false, traits, tips: a.tips.map(line).filter(Boolean).slice(0, MAX_TIPS), care: a.care };
}

export interface StyleBar {
  key: TraitKey | "interest";
  label: string;
  level: number;
  word: string;
  why: string;
  /** How many messages it is based on; null for interest, which is counted. */
  basedOn: number | null;
  quote: string | null;
}

/** What people see: words for the levels, and a real message as evidence. `texts` holds the messages that still exist. */
export function toBars(s: StoredStyle, texts: Map<string, string>, interest: StyleBar): StyleBar[] {
  if (s.withheld) return [];
  const read = s.traits.map((t): StyleBar => {
    const left = t.items.filter((id) => texts.has(id));
    const quote = left.length ? texts.get(left[0]!)!.replace(/\s+/g, " ").trim() : null;
    return { key: t.key, label: TRAITS[t.key].label, level: t.level, word: TRAITS[t.key].words[t.level - 1]!, why: t.why, basedOn: left.length, quote: quote && quote.length > LINE ? `${quote.slice(0, LINE - 1).trimEnd()}…` : quote };
  });
  return [...read, interest];
}

const DAY = 86_400_000;
export const INTEREST_DAYS = 14;

/** Interest is counted: on how many of the last 14 days they wrote, and how often they answered the Page. `items` oldest first. */
export function interestBar(items: { fromPage: boolean; comment: boolean; at: Date }[], firstAt: Date | null, now: Date, timezone: string): StyleBar {
  const local = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const dayNo = (d: Date) => Math.round(Date.parse(`${local.format(d)}T00:00:00Z`) / DAY);
  const today = dayNo(now);
  const recent = items.filter((i) => dayNo(i.at) > today - INTEREST_DAYS);
  const days = new Set(recent.filter((i) => !i.fromPage).map((i) => dayNo(i.at))).size;
  const span = Math.max(1, Math.min(INTEREST_DAYS, firstAt ? today - dayNo(firstAt) + 1 : INTEREST_DAYS));
  const share = days / Math.max(7, span); // a chat two days old is not "every day" yet
  const level = share >= 0.85 ? 5 : share >= 0.5 ? 4 : share >= 0.2 ? 3 : share > 0 ? 2 : 1;

  let asked = 0;
  let answered = 0;
  const chat = recent.filter((i) => !i.comment);
  chat.forEach((i, n) => {
    const next = chat[n + 1];
    if (!i.fromPage || next?.fromPage) return; // several messages in a row are one turn
    if (next) answered++;
    else if (now.getTime() - i.at.getTime() < DAY) return; // they still have time
    asked++;
  });
  const wrote = span === 1 ? "Started writing today." : `Wrote on ${days} of the last ${span} days.`;
  return { key: "interest", label: "Interest", level, word: INTEREST[level - 1]!, why: asked ? `${wrote} Answered the Page ${answered} of ${asked} ${asked === 1 ? "time" : "times"}.` : wrote, basedOn: null, quote: null };
}

const CARE_FOR_DRAFT: Record<Care, string> = {
  none: "",
  low: "They sounded low lately. Be kind and calm, don't push or sell anything, and when it fits suggest talking to someone they trust.",
  attached: "They seem to be getting very attached to the Page. Be kind and honest, keep it light, and don't encourage them to depend on it or make romantic promises.",
};

/** What an AI draft is told about answering this person. Empty when there is nothing to say. */
export function styleForDraft(s: StoredStyle | null): string {
  if (!s || s.withheld) return "";
  return [CARE_FOR_DRAFT[s.care], ...s.tips].filter(Boolean).map((t) => `- ${t}`).join("\n");
}
