import assert from "node:assert/strict";
import { test } from "node:test";
import { leaksPersonaNotes } from "./captionCheck.js";

const voice = "Warm and playful. Uses italic emojis like 🌸 and slang 'tbh', 'so cute' to keep it light.";

test("flags a caption that copies the voice notes", () => {
  assert.equal(leaksPersonaNotes("Hey friends! Uses italic emojis like 🌸 and slang 'tbh', 'so cute' to keep it light ☕", [voice]), true);
});

test("flags placeholders and bullets", () => {
  assert.equal(leaksPersonaNotes("Slow sips today.\n• @topfan what's yours?", [voice]), true);
});

test("passes a caption that only follows the voice", () => {
  assert.equal(leaksPersonaNotes("Slow sips and a sunny window seat ☕🌸 tbh this is my happy place. What's your morning pick-me-up?", [voice]), false);
});
