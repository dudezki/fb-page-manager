import assert from "node:assert/strict";
import { test } from "node:test";
import { CHARACTER_REFERENCES, MAX_REFERENCES, takesReferences } from "./referenceModels.js";

test("chat models from Google take reference images", () => {
  assert.equal(takesReferences("google/gemini-3.1-flash-image", "chat"), true);
});

test("image models take references only when Gateway's edits endpoint accepts them", () => {
  assert.equal(takesReferences("openai/gpt-image-2", "images"), true);
  assert.equal(takesReferences("klingai/kling-image-4.0", "images"), false);
  assert.equal(takesReferences("meta/muse-image-2.0", "images"), false);
});

test("non-Google chat models are text-only", () => {
  assert.equal(takesReferences("openai/gpt-image-2", "chat"), false);
});

test("a prompt carries at most four character references, six in all", () => {
  assert.equal(CHARACTER_REFERENCES, 4);
  assert.equal(MAX_REFERENCES, 6);
});
