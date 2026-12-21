import assert from "node:assert/strict";
import { test } from "node:test";
import { summarize } from "./postSummary.js";

const names = { character: "Mika", by: "Lucky" };

test("totals AI images and cost per model, most-used first", () => {
  const s = summarize(
    [
      { model: "google/nano-banana-2", source: "ai", n: 1, cost: 0.04 },
      { model: "openai/gpt-image-2", source: "ai", n: 2, cost: 0.36 },
    ],
    { model: "openai/gpt-image-2", source: "ai" },
    names,
  );
  assert.equal(s.imagesMade, 3);
  assert.ok(Math.abs(s.costUsd! - 0.4) < 1e-9);
  assert.deepEqual(s.models.map((m) => m.model), ["openai/gpt-image-2", "google/nano-banana-2"]);
  assert.equal(s.model, "openai/gpt-image-2");
  assert.equal(s.uploaded, false);
});

test("leaves uploads out of images made and cost", () => {
  const s = summarize([{ model: null, source: "upload", n: 1, cost: null }], { model: null, source: "upload" }, names);
  assert.equal(s.imagesMade, 0);
  assert.equal(s.costUsd, null);
  assert.equal(s.model, null);
  assert.equal(s.uploaded, true);
  assert.deepEqual(s.models, []);
});

test("reports no cost when no image reported one", () => {
  const s = summarize([{ model: "x/y", source: "ai", n: 2, cost: null }], { model: null, source: null }, { character: null, by: null });
  assert.equal(s.costUsd, null);
  assert.equal(s.imagesMade, 2);
  assert.equal(s.model, null);
});
