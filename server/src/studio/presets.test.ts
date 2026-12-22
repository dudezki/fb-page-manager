import assert from "node:assert/strict";
import { test } from "node:test";
import { MOOD_PRESETS, moodLine, SHOT_PRESETS, shotLine } from "./presets.js";

test("presets have unique slug ids and one line each", () => {
  for (const list of [SHOT_PRESETS, MOOD_PRESETS]) {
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
