import assert from "node:assert/strict";
import { test } from "node:test";

process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL ??= "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");
const { buildWritePrompt, hasWords, isTheirWords } = await import("./translatePrompt.js");

test("only words are worth translating, in any script", () => {
  for (const t of ["Hola", "你好", "مرحبا", "see https://example.test"]) assert.equal(hasWords(t), true, t);
  for (const t of ["", "😍👍", "123 !?", "https://example.test/hola", "www.example.test"]) assert.equal(hasWords(t), false, t);
});

test("'Sent a photo' counts as words only when there is no photo", () => {
  const i = { fromPage: false, text: "Sent a photo", attachments: [] };
  assert.equal(isTheirWords(i), true);
  assert.equal(isTheirWords({ ...i, attachments: [{ kind: "image", url: "https://cdn.test/a.jpg" }] }), false);
});

test("a long chat sends only its latest messages, shortened", () => {
  const { their_messages: m } = JSON.parse(buildWritePrompt("Hi", Array.from({ length: 30 }, (_, i) => `${i} ${"é".repeat(900)}`)).prompt);
  assert.equal(m.length, 10);
  assert.ok(m[0].startsWith("20 ") && m.every((t: string) => t.length === 300));
});
