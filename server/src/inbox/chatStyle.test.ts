import assert from "node:assert/strict";
import { test } from "node:test";
import { interestBar, toBars, toStored, styleForDraft, type StyleAnswer } from "./chatStyle.js";
import { buildDraftPrompt } from "./draftPrompt.js";
import { buildInsightPrompt } from "./insightPrompt.js";
import type { HistoryItem } from "./store.js";

const items: HistoryItem[] = [
  { id: "a", fromPage: false, text: "Hi!", comment: false, createdAt: "2026-12-22T10:00:00.000Z" },
  { id: "p", fromPage: true, text: "Hello", comment: false, createdAt: "2026-12-22T10:01:00.000Z" },
  { id: "b", fromPage: false, text: "That café looked so cozy though…", comment: false, createdAt: "2026-12-22T10:02:00.000Z" },
];
const t = (level: number, messages: number[], why = "Shows it.") => ({ level, why, messages });
const answer = (o: Partial<StyleAnswer> = {}): StyleAnswer => ({ mayBeUnder18: false, warmth: t(9, [1]), openness: t(3, []), playfulness: t(4, [2, 2, 7]), directness: t(2, [2, 1], "Hints at going."), tips: ["Keep it short."], care: "none", ...o });
const interest = interestBar([], null, new Date(), "UTC");

test("a bar needs a real message of theirs behind it, and levels stay between 1 and 5", () => {
  const s = toStored(answer(), items);
  assert.deepEqual(s.traits.map((x) => [x.key, x.level, x.items]), [["warmth", 5, ["a"]], ["playfulness", 4, ["b"]], ["directness", 2, ["b", "a"]]]);
});

test("bars use our words and quote the clearest message; a removed message is no longer quoted", () => {
  const s = toStored(answer(), items);
  const all = toBars(s, new Map([["a", "Hi!"], ["b", items[2]!.text]]), interest);
  const d = all.find((x) => x.key === "directness")!;
  assert.deepEqual([d.word, d.basedOn, d.quote, d.why], ["Hints, rarely asks", 2, items[2]!.text, "Hints at going."]);
  assert.equal(all.at(-1)!.key, "interest");
  const gone = toBars(s, new Map([["a", "Hi!"]]), interest).find((x) => x.key === "directness")!;
  assert.deepEqual([gone.basedOn, gone.quote], [1, "Hi!"]);
});

test("nothing is kept about someone who may be a child", () => {
  const s = toStored(answer({ mayBeUnder18: true, care: "low" }), items);
  assert.deepEqual(s, { withheld: true, traits: [], tips: [], care: "none" });
  assert.deepEqual(toBars(s, new Map(), interest), []);
  assert.equal(styleForDraft(s), "");
});

test("lines about weak spots, the mind, money or contact details are dropped", () => {
  const s = toStored(answer({ tips: ["They seem lonely, use that.", "Easy to persuade.", "Get them to spend more.", "Call 0917 123 4567", "• Ask one clear question.", "Match the playful tone.", "Keep it short.", "A fourth."], warmth: t(4, [1], "Sounds depressed.") }), items);
  assert.deepEqual(s.tips, ["Ask one clear question.", "Match the playful tone.", "Keep it short."]);
  assert.equal(s.traits[0]!.why, "");
});

test("interest counts the days they wrote, in the Page's time zone, and the turns they answered", () => {
  const now = new Date("2026-12-23T04:00:00Z");
  const at = (d: number, h: number, fromPage = false, comment = false) => ({ fromPage, comment, at: new Date(Date.UTC(2026, 11, d, h)) });
  // 17:00 UTC on the 21st is already the 22nd in Manila, so these are two days, not one.
  const two = interestBar([at(21, 10), at(21, 17)], new Date(Date.UTC(2026, 11, 1)), now, "Asia/Manila");
  assert.deepEqual([two.level, two.why], [2, "Wrote on 2 of the last 14 days."]);
  // Page turns: 20th answered, two in a row on the 21st never answered, today's still has time.
  const chat = interestBar([at(20, 1, true), at(20, 2), at(21, 1, true), at(21, 2, true)], new Date(Date.UTC(2026, 11, 1)), now, "UTC");
  assert.match(chat.why, /Answered the Page 1 of 2 times\./);
  const waiting = interestBar([at(20, 1, true), at(20, 2), at(23, 2, true)], new Date(Date.UTC(2026, 11, 1)), now, "UTC");
  assert.match(waiting.why, /Answered the Page 1 of 1 time\./);
  assert.equal(interestBar([], new Date(Date.UTC(2026, 10, 1)), now, "UTC").word, "Quiet lately");
  const daily = Array.from({ length: 14 }, (_, i) => at(10 + i, 1));
  assert.equal(interestBar(daily, new Date(Date.UTC(2026, 11, 1)), now, "UTC").word, "Writes almost daily");
  assert.notEqual(interestBar([at(23, 1)], new Date(Date.UTC(2026, 11, 23)), now, "UTC").level, 5);
});

test("the reading numbers their messages and takes notes only from new ones", () => {
  const o = { personName: "Mika", pageName: "Skye", notes: "", items, timezone: "UTC" };
  const { system, prompt } = buildInsightPrompt({ ...o, style: true, newFrom: 2 });
  assert.match(prompt, /<earlier_messages>\n#1 \[[^\n]*Mika: Hi!\n\[[^\n]*Page: Hello\n<\/earlier_messages>\n\n<messages>\n#2 /);
  assert.match(system, /"style"/);
  const plain = buildInsightPrompt(o);
  assert.doesNotMatch(plain.system + plain.prompt, /"style"|#1|earlier/);
});

test("drafts get the tips as guidance, care first", () => {
  const style = styleForDraft(toStored(answer({ care: "low" }), items));
  assert.match(style, /^- They sounded low lately[^\n]*\n- Keep it short\.$/);
  const d = { pageName: "Skye", settings: null, thread: { kind: "message" as const, personName: "Mika", post: null }, items: [{ fromPage: false, senderName: "Mika", text: "hi", hidden: false }], notes: "" };
  assert.match(buildDraftPrompt({ ...d, style }).prompt, /<how_to_reply>\n- They sounded low/);
  assert.doesNotMatch(buildDraftPrompt(d).prompt, /how_to_reply/);
});
