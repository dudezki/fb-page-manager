import { findGaps } from "../inbox/text.js";
import { leaksPersonaNotes } from "../studio/captionCheck.js";
import { MAX_REPLY_CHARS } from "./settings.js";

/** The last look at an automatic reply, in plain code. Null when it may go out; otherwise why it may not. */

const ASKS = /\b(?:send|give|share|provide|enter|type|need|what(?:s| is)|ano(?: po)?(?: ang)?|pakisend|paki ?bigay)\b[^.!?\n]{0,50}/;
const SECRET = /(?:\b(?:credit|debit|atm) ?card (?:number|no\b|details)|\bcard (?:number|no\b|details)|\bcvv\b|\bcvc\b|\bpin code\b|\botp\b|\bone[- ]time (?:pin|password|code)|\b(?:bank )?account (?:number|no\b)|\bpassword\b)/;
const YOURS = new RegExp(`${ASKS.source}\\b(?:your|yung|iyong|inyong)\\b[^.!?\\n]{0,30}${SECRET.source}`, "i");
const PERSON = /\b(?:i am|im|i'm|i’m|ako(?:'y| ay)?(?: po)?(?: ay)?(?: isang)?) (?:not (?:a |an )?(?:bot|robot|ai|automated)|(?:a |an )?(?:real |actual )?(?:human|person|tao)\b)|\bhindi (?:po )?ako (?:bot|robot|ai)\b/i;

const AMOUNT = /(?:₱|\bphp\.?|\bp(?=\s?\d)|\$|€|£|\busd)\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(?:pesos?|php|piso|dollars?|usd)\b/gi;
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const value = (n: string) => Number(n.replace(/,/g, ""));

/** Prices in the reply that are in none of the sources: a price it made up or worked out itself. */
export function unknownPrices(reply: string, sources: string[]): string[] {
  const known = new Set(sources.flatMap((s) => (s.match(NUMBER) ?? []).map(value)));
  return [...reply.matchAll(AMOUNT)].filter((m) => !known.has(value(m[1] ?? m[2]!))).map((m) => m[0].trim());
}

export type ReplyProblem = { reason: string; /** The AI may fix it by writing again; a missing fact it can't. */ rewrite: string | null };

export function replyProblem(reply: string, o: { persona: string; sources: string[] }): ReplyProblem | null {
  if (findGaps(reply).length) return { reason: "a blank it couldn’t fill", rewrite: null };
  if (YOURS.test(reply)) return { reason: "it asked for card or bank details", rewrite: null };
  if (PERSON.test(reply)) return { reason: "it said it is a person", rewrite: "Your reply claimed to be a person. Never do that; if they asked, say you are the Page's automated assistant." };
  if (unknownPrices(reply, o.sources).length) return { reason: "a price it wasn’t given", rewrite: null };
  if (o.persona && leaksPersonaNotes(reply, [o.persona])) return { reason: "it repeated its own notes", rewrite: "Your reply copied the persona notes or used formatting. Write it again in plain text, following the voice without mentioning it." };
  if (reply.length > MAX_REPLY_CHARS) return { reason: "it was too long", rewrite: `Your reply was over ${MAX_REPLY_CHARS} characters. Write it again, much shorter.` };
  return null;
}
