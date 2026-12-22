import assert from "node:assert/strict";
import { test } from "node:test";
import { MOOD_PRESETS, moodLine, OUTFIT_COLOURS, OUTFIT_PRESETS, outfitLine, SHOT_PRESETS, shotLine } from "./presets.js";

test("presets have unique slug ids and one line each", () => {
  for (const list of [SHOT_PRESETS, MOOD_PRESETS, OUTFIT_PRESETS]) {
    const ids = list.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const p of list) {
      assert.match(p.id, /^[a-z]+(-[a-z]+)*$/);
      assert.ok(p.line.length > 20 && !p.line.includes("\n"));
    }
  }
  assert.equal(SHOT_PRESETS.length, 16);
  assert.equal(MOOD_PRESETS.length, 10);
  assert.match(shotLine("waist-up")!, /legs and feet out of frame/);
  assert.equal(moodLine("nope"), null);
  assert.equal(shotLine(null), null);
});

test("an outfit states the clothes, and a colour only when one is picked", () => {
  assert.equal(OUTFIT_PRESETS.length, 40);
  assert.equal(OUTFIT_COLOURS.length, 8);
  assert.equal(outfitLine("trench-coat"), "Belted trench coat, knit top, jeans, ankle boots. The person wears exactly this, unless the scene says otherwise.");
  assert.match(outfitLine("trench-coat", "cream")!, /Main colour: cream, replacing/);
  assert.equal(outfitLine(null, "cream"), null);
  assert.equal(outfitLine("nope"), null);
});
