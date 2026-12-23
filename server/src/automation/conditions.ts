import { zonedParts } from "../analytics/time.js";
import type { ConditionConfig } from "./graph.js";

/** The questions a Condition step asks. Plain code, no AI, so they are free and always answer the same way. */

const flat = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[’']/g, "").replace(/\s+/g, " ").trim();

const SOMEONE = "(?:real |actual |live |human |tunay na )?(?:person|human|agent|someone|somebody|staff|representative|rep|owner|manager|admin|tao|team|operator)";
const PERSON = [
  new RegExp(`\\b(?:talk|speak|chat|connect|transfer|pass)\\b(?: me)?(?: directly)? (?:to|with) (?:a |an |the |your |any )?${SOMEONE}\\b`),
  /\b(?:real|actual|live) (?:person|human|agent)\b/,
  /\b(?:human|person|agent|staff|representative|operator) (?:please|pls|po|naman)\b/,
  /^(?:human|agent|person|representative|operator|customer service)[.!?]*$/,
  /\b(?:makausap|kausapin|kausap)\b.{0,30}\b(?:tao|staff|owner|admin|agent|may ari|may-ari|manager)\b/,
  /\bcan (?:a|an|some) ?(?:real )?(?:person|human|one|body|agent)\b.{0,15}\b(?:help|reply|answer|call)\b/,
  /\b(?:i )?(?:want|need|gusto ko(?: ng| po ng)?) (?:a |an )?(?:real |live |human )?(?:person|human|agent|tao)\b/,
];
/** Asking what they are talking to ("are you a real person?") is a question to answer, not a request for a person. */
const WHO = new RegExp(
  `\\b(?:(?:are|r) (?:you|u)|is (?:this|that|it)|am i (?:talking|speaking|chatting) (?:to|with)) (?:(?:really|actually|even|a|an) )*${SOMEONE}\\b|^${SOMEONE} (?:po )?(?:ka|kayo|ba)\\b`,
  "g",
);
/** Only a message that is a request to stop, not one that mentions stopping ("which bus stop?"). */
const STOP = /^(?:please |pls |paki ?)?(?:stop|unsubscribe|opt ?out|cancel messages|tigil|tama na)(?: (?:it|this|po|na|please|pls|now|messaging(?: me)?|texting(?: me)?|sending(?: me)?(?: messages)?|replying|messages))*[.! ]*$/;
const STOP_LONG = /\b(?:stop|quit) (?:messaging|texting|contacting|sending me|replying to me)\b|\b(?:dont|do not) (?:message|contact|text) me\b|\bwag (?:nyo |niyo |mo )?(?:na )?(?:akong?|ako) (?:i-?)?(?:message|text|chat)\b/;

/** Whether a message asks for a person, or asks the Page to stop. */
export function asksFor(text: string): "person" | "stop" | null {
  const t = flat(text);
  if (STOP.test(t) || STOP_LONG.test(t)) return "stop";
  const rest = t.replace(WHO, " ");
  return PERSON.some((r) => r.test(rest)) ? "person" : null;
}

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

/** Whether `at` falls in the open hours, in the Page's time zone. Hours past midnight belong to the day they opened. */
export function inHours(at: Date, tz: string, h: ConditionConfig["hours"]): boolean {
  const p = zonedParts(at, tz);
  const now = p.hour * 60 + p.minute;
  const [from, to] = [minutes(h.from), minutes(h.to)];
  if (from < to) return h.days.includes(p.weekday) && now >= from && now < to;
  return (h.days.includes(p.weekday) && now >= from) || (h.days.includes((p.weekday + 6) % 7) && now < to);
}

/** Whether a whole keyword or phrase appears in the message. */
export function hasKeyword(text: string, keywords: string[]): string | null {
  const t = ` ${flat(text).replace(/[^\p{L}\p{N}₱$%]+/gu, " ").trim()} `;
  return keywords.find((k) => t.includes(` ${flat(k).replace(/[^\p{L}\p{N}₱$%]+/gu, " ").trim()} `)) ?? null;
}
