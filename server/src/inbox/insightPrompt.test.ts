import assert from "node:assert/strict";
import { test } from "node:test";
import { buildInsightPrompt, mergeInsight } from "./insightPrompt.js";

test("the team's lines stay exactly as written; only named ones go, and new ones are added", () => {
  const r = mergeInsight("Prefers Taglish.\n\n- Asked about the camera", { add: ["Loves cafés.", "• prefers taglish"], remove: [2, 9] }, 2000);
  assert.deepEqual(r.lines, [
    { text: "Prefers Taglish.", kind: "same" },
    { text: "- Asked about the camera", kind: "removed" },
    { text: "• Loves cafés.", kind: "added" },
  ]);
  assert.equal(r.notes, "Prefers Taglish.\n• Loves cafés.");
});

test("contact details, blanks and lines past the limit are dropped", () => {
  const r = mergeInsight("", { add: ["Call them at 0917 123 4567", "ana@example.com", "  ", "Likes trains", "See https://x.y"], remove: [] }, 2000);
  assert.equal(r.notes, "• Likes trains");
  assert.equal(mergeInsight("x".repeat(1995), { add: ["Likes trains"], remove: [] }, 2000).lines.length, 1);
});

test("the prompt numbers the notes, uses the Page's time zone and forbids sensitive notes", () => {
  const { system, prompt } = buildInsightPrompt({
    personName: "Mika",
    pageName: "Skye",
    notes: "One\nTwo",
    timezone: "Asia/Manila",
    items: [{ fromPage: false, text: "hi\nthere", comment: true, createdAt: "2026-12-22T16:30:00.000Z" }],
  });
  assert.match(prompt, /1\. One\n2\. Two/);
  assert.match(prompt, /Dec 23, 12:30\sAM\] Mika \(public comment\): hi there/);
  assert.match(system, /Never write down[^\n]*health, religion/);
});
