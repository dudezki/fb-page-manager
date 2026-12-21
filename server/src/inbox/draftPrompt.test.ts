import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultPageSettings } from "../pageSettingsSchema.js";
import { buildDraftPrompt, DRAFT_SYSTEM } from "./draftPrompt.js";

const items = [
  { fromPage: false, senderName: "Mika Reyes", text: "hiii love your film shots!! what camera is that?", hidden: false },
  { fromPage: true, senderName: "Skye", text: "Thank you! It's my Pentax K1000", hidden: false },
  { fromPage: false, senderName: "Mika Reyes", text: "omg where is that café??", hidden: false },
];

test("a message draft carries the persona, notes, history and the no-invented-facts rule", () => {
  const settings = { ...defaultPageSettings(), persona: "Skye, a film photographer in Manila", aiRole: "persona" as const, language: "English" };
  const { system, prompt } = buildDraftPrompt({
    pageName: "Skye Valencia",
    settings,
    thread: { kind: "message", personName: "Mika Reyes", post: null },
    items,
    notes: "Prefers Taglish.",
  });
  assert.ok(system.startsWith(DRAFT_SYSTEM));
  assert.match(system, /Never invent facts/);
  assert.match(system, /\[café name\]/);
  assert.match(system, /Skye, a film photographer/);
  assert.doesNotMatch(system, /replaces any other language rule/);
  assert.match(prompt, /private Messenger conversation/);
  assert.match(prompt, /Prefers Taglish/);
  assert.match(prompt, /Page: Thank you! It's my Pentax K1000/);
  assert.match(prompt, /latest message\.$/);
});

test("a comment draft includes the post and says the reply is public", () => {
  const { prompt } = buildDraftPrompt({
    pageName: "Skye Valencia",
    settings: null,
    thread: { kind: "comment", personName: "Mika Reyes", post: { id: "p", message: "Greatful Wakeup ☕", permalink: null, picture: null, createdAt: null } },
    items: [items[2]!],
    notes: "",
    instruction: "shorter",
    current: "Haha it's [café name] in Maginhawa!",
  });
  assert.match(prompt, /reply is public/);
  assert.match(prompt, /<post>\nGreatful Wakeup ☕\n<\/post>/);
  assert.match(prompt, /Rewrite the current draft following the instruction\./);
  assert.doesNotMatch(prompt, /<notes>/);
});
