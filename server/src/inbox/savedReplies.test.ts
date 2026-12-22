import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDraftPrompt } from "./draftPrompt.js";
import { fillReply } from "./text.js";

test("a saved reply gets the person's first name, full name and the Page", () => {
  const who = { person: "Ana Cruz", page: "Kapé Kuwento" };
  assert.equal(fillReply("Hi, [name]! This is [page].", who), "Hi, Ana! This is Kapé Kuwento.");
  assert.equal(fillReply("Order for [Full Name]: [order number]", who), "Order for Ana Cruz: [order number]");
  assert.equal(fillReply("Hi [name]", { person: "$& Co", page: "" }), "Hi $&");
});

test("without a name the greeting still reads right", () => {
  const who = { person: "", page: "P" };
  assert.equal(fillReply("Hi, [name]! Thanks.", who), "Hi! Thanks.");
  assert.equal(fillReply("Hi [name], thanks.", who), "Hi, thanks.");
  assert.equal(fillReply("[name], hello", who), "hello");
});

test("drafts read the saved replies only when there are some", () => {
  const base = { pageName: "P", settings: null, thread: { kind: "message" as const, personName: "Ana", post: null }, items: [], notes: "" };
  const { system, prompt } = buildDraftPrompt({ ...base, savedReplies: [{ name: "Price list", text: "₱380 for 250 g" }] });
  assert.match(prompt, /<saved_replies>\n- Price list: ₱380 for 250 g\n<\/saved_replies>/);
  assert.match(system, /facts the team approved/);
  const none = buildDraftPrompt({ ...base, savedReplies: [] });
  assert.doesNotMatch(none.prompt + none.system, /saved_replies|saved replies/);
  const long = buildDraftPrompt({ ...base, savedReplies: Array.from({ length: 50 }, (_, i) => ({ name: `R${i}`, text: "x".repeat(2000) })) });
  assert.ok(long.prompt.length < 13_000);
});
