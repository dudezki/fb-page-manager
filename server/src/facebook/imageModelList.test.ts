import assert from "node:assert/strict";
import { test } from "node:test";
import { __test, ImageModelListSchema } from "./imageModelList.js";

const { shortName, toCatalog, priceLabel, shortDescription, seedList, withoutRetired } = __test;

test("image models and Gemini image models enter the catalog; text and video models don't", () => {
  assert.equal(toCatalog({ id: "bytedance/seedream-5.5", type: "image", name: "Seedream 5.5", pricing: { image: "0.035" } })?.api, "images");
  assert.equal(
    toCatalog({ id: "google/gemini-3-pro-image", type: "language", tags: ["image-generation"], pricing: { input: "0.000002", output: "0.000012" } })?.api,
    "chat",
  );
  assert.equal(toCatalog({ id: "anthropic/claude-opus-5-5", type: "language", tags: ["reasoning"] }), null);
  assert.equal(toCatalog({ id: "google/veo-4", type: "video" }), null);
  assert.equal(toCatalog({ id: "no-slash", type: "image" }), null);
});

test("prices read like the picker shows them", () => {
  assert.equal(priceLabel({ perImage: 0.015, perToken: null }), "1.5¢ per image");
  assert.equal(priceLabel({ perImage: 0.25, perToken: null }), "25¢ per image");
  assert.equal(priceLabel({ perImage: 1.2, perToken: null }), "$1.20 per image");
  assert.equal(priceLabel({ perImage: null, perToken: { in: 5e-6, out: 30e-6 } }), "$5 in · $30 out / 1M tokens");
  assert.equal(priceLabel({ perImage: null, perToken: { in: 2.3e-6, out: 3.8e-6 } }), "$2.30 in · $3.80 out / 1M tokens");
  assert.equal(priceLabel({ perImage: null, perToken: { in: 0.5e-6, out: 3e-6 } }), "$0.50 in · $3 out / 1M tokens");
  assert.equal(priceLabel({ perImage: null, perToken: null }), null);
});

test("descriptions keep their first sentence", () => {
  assert.equal(shortDescription("FLUX.2 is new. It does more."), "FLUX.2 is new.");
  assert.ok(shortDescription("x".repeat(400)).length <= 150);
});

test("the starting list keeps the original ids, without FLUX, and defaults to the first", () => {
  const l = seedList();
  assert.deepEqual(
    l.models.map((m) => m.id),
    ["gpt-image-2", "nano-banana-2", "kling-4", "muse-2", "mai-image-2.7", "minimax-h3"],
  );
  assert.equal(l.defaultId, "gpt-image-2");
  assert.ok(ImageModelListSchema.safeParse(l).success);
});

test("a saved list must be non-empty, unique, with its default inside", () => {
  const m = { id: "a", gateway: "x/a", label: "", api: "images" as const };
  assert.equal(ImageModelListSchema.safeParse({ models: [], defaultId: "a" }).success, false);
  assert.equal(ImageModelListSchema.safeParse({ models: [m, m], defaultId: "a" }).success, false);
  assert.equal(ImageModelListSchema.safeParse({ models: [m], defaultId: "b" }).success, false);
  assert.equal(ImageModelListSchema.safeParse({ models: [{ ...m, gateway: "not an id" }], defaultId: "a" }).success, false);
  assert.equal(ImageModelListSchema.safeParse({ models: [m], defaultId: "a" }).success, true);
});

test("long Gateway names drop their bracketed part", () => {
  assert.equal(shortName("Nano Banana Pro (Gemini 3 Pro Image)"), "Nano Banana Pro");
  assert.equal(shortName("FLUX.2 [pro]"), "FLUX.2 [pro]");
  assert.equal(shortName("(odd)"), "(odd)");
});

test("a saved list loses FLUX 3.1 and the old letters switch; the default moves when FLUX held it", () => {
  const flux = { id: "flux-3.1", gateway: "bfl/flux-3.1-image", label: "FLUX 3.1", letters: false, api: "images" as const };
  const gpt = { id: "gpt-image-2", gateway: "openai/gpt-image-2", label: "", letters: true, api: "images" as const };
  const parsed = ImageModelListSchema.parse({ models: [flux, gpt], defaultId: "flux-3.1" });
  assert.equal("letters" in parsed.models[0]!, false);
  const l = withoutRetired(parsed);
  assert.deepEqual(
    l.models.map((m) => m.id),
    ["gpt-image-2"],
  );
  assert.equal(l.defaultId, "gpt-image-2");
  assert.equal(withoutRetired(ImageModelListSchema.parse({ models: [flux], defaultId: "flux-3.1" })).defaultId, "gpt-image-2");
});
