import assert from "node:assert/strict";
import { test } from "node:test";
import { leastThinking, toTextModel } from "./textModels.js";

const raw = (o: object = {}) => ({
  id: "google/gemini-3.8-flash",
  type: "language",
  owned_by: "google",
  name: "Gemini 3.8 Flash",
  description: "Gemini 3.8 Flash is the high-efficiency powerhouse. It does more.",
  no_training: "all",
  tags: ["structured-output", "vision"],
  modalities: { input: ["text", "image"], output: ["text"] },
  pricing: { input: "0.00000075", output: "0.00000375" },
  ...o,
});

test("a text model reads as a name, a description and a price", () => {
  const m = toTextModel(raw())!;
  assert.equal(m.description, "Gemini 3.8 Flash is the high-efficiency powerhouse. It does more.");
  assert.deepEqual(m.price, { in: "$0.75", out: "$3.75" });
  assert.equal(m.free, false);
  assert.equal(m.privacy, null);
  assert.deepEqual(toTextModel(raw({ pricing: { input: "0.000002", output: "0.00001" } }))!.price, { in: "$2", out: "$10" });
  assert.deepEqual(toTextModel(raw({ pricing: { input: "0.000000035", output: "0.00000014" } }))!.price, { in: "$0.035", out: "$0.14" });
});

test("thinking as little as possible is asked for in a way the model takes", () => {
  const effort = (...values: string[]) => ({ type: "effort", values });
  assert.deepEqual(leastThinking({ reasoning_options: [{ type: "toggle" }, effort("none", "low", "high")] }), { effort: "none" });
  assert.deepEqual(leastThinking({ reasoning_options: [effort("low", "medium", "high")] }), { effort: "low" });
  assert.deepEqual(leastThinking({ reasoning_options: [{ type: "toggle" }, effort("high", "max")] }), { enabled: false });
  assert.equal(leastThinking({ reasoning_options: [effort("high", "max")] }), null);
  assert.equal(leastThinking({ reasoning_options: [{ type: "budget_tokens", min: 1024 }] }), null);
  assert.equal(leastThinking({}), null);
});

test("image, video, batch, retired and filter models are left out", () => {
  assert.equal(toTextModel(raw({ type: "image" })), null);
  assert.equal(toTextModel(raw({ modalities: { output: ["text", "image"] } })), null);
  assert.equal(toTextModel(raw({ modalities: undefined })), null);
  assert.equal(toTextModel(raw({ tags: ["vision"] })), null);
  assert.equal(toTextModel(raw({ id: "openai/gpt-6-luna-batch" })), null);
  assert.equal(toTextModel(raw({ id: "openai/gpt-oss-safeguard-20b" })), null);
  assert.equal(toTextModel(raw({ deprecated_at: 1 })), null);
});

test("Free needs two listed zeros, and says when the provider may use the text", () => {
  const zero = { input: "0", output: "0" };
  assert.equal(toTextModel(raw({ pricing: zero }))!.free, true);
  assert.equal(toTextModel(raw({ pricing: { input: "0.00000005", output: "0" } }))!.free, false);
  for (const pricing of [{}, undefined, { input: "", output: "" }, { input: "0" }]) {
    const m = toTextModel(raw({ pricing }))!;
    assert.equal(m.free, false);
    assert.equal(m.price, null);
  }
  const says = (description: string, no_training = "none") => toTextModel(raw({ pricing: zero, description, no_training }))!.privacy;
  assert.equal(says("A model. The provider may retain prompts and responses for model improvement."), "trains");
  assert.equal(says("Free under contributor terms: Reflection may use prompts and outputs to improve its models."), "trains");
  assert.equal(says("An open-weight model for coding."), "unclear");
  assert.equal(says("An open-weight model for coding.", "all"), null);
});
