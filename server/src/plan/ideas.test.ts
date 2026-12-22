import assert from "node:assert/strict";
import { test } from "node:test";
import { bySlot, dayIn, freeTimes, isDate, pickTimes, setupLine, weekBounds } from "./ideas.js";

const raw = (o: object = {}) => ({ slot: 1, title: "Rooftop golden hour", scene: "Leaning on the rail, smiling.", shot: "waist-up", mood: "", place: "rooftop-bar", environment: "golden-hour", outfit: "linen", colour: "cream", caption: "Last light.", hashtags: ["#sun"], ...o });
const outfits = [{ id: "linen", colours: true }, { id: "mine", colours: false }];

test("a week is seven days in the person's own time zone, across a clock change", () => {
  const manila = weekBounds("2026-12-29", "Asia/Manila");
  assert.equal(manila.from.toISOString(), "2026-12-28T16:00:00.000Z");
  assert.equal(manila.to.toISOString(), "2027-01-04T16:00:00.000Z");
  const ny = weekBounds("2026-10-30", "America/New_York"); // clocks go back on 1 November
  assert.equal(+ny.to - +ny.from, 7 * 86_400_000 + 3_600_000);
  assert.ok(isDate("2028-02-29") && !isDate("2027-02-29") && !isDate("2027-2-1"));
});

test("days with a post are skipped and the best times win, in date order", () => {
  const tz = "Asia/Manila";
  const t = (d: number, value: number) => ({ at: new Date(Date.UTC(2026, 11, d, 12)), value });
  const free = freeTimes([t(24, 1), t(25, 3), t(26, 2), t(27, 5)], [new Date(Date.UTC(2026, 11, 26, 16, 30))], tz); // 00:30 on the 27th in Manila
  assert.deepEqual(free.map((f) => dayIn(f.at, tz)), ["2026-12-24", "2026-12-25", "2026-12-26"]);
  assert.deepEqual(pickTimes(free, 2).map((d) => dayIn(d, tz)), ["2026-12-25", "2026-12-26"]);
});

test("picks that don't exist are dropped, not the idea; unusable and extra ideas are", () => {
  const got = bySlot([raw({ shot: "drone", colour: "neon" }), raw({ title: "second for the same time" }), raw({ slot: 2, caption: " " }), raw({ slot: 3, outfit: "mine", place: "", environment: "night" }), raw({ slot: 9 })], 3, outfits);
  assert.deepEqual([...got.keys()], [1, 3]);
  assert.deepEqual([got.get(1)!.title, got.get(1)!.shot, got.get(1)!.outfit, got.get(1)!.outfitColour, got.get(1)!.place], ["Rooftop golden hour", null, "linen", null, "rooftop-bar"]);
  // A saved outfit keeps its own colours, and time or weather needs a place.
  assert.deepEqual([got.get(3)!.outfit, got.get(3)!.outfitColour, got.get(3)!.environment], ["mine", null, null]);
});

test("the setup reads as one line of names", () => {
  assert.equal(setupLine({ shot: "waist-up", mood: null, place: "rooftop-bar", environment: "golden-hour", outfitColour: "cream" }, "Linen set"), "Waist up · Linen set, cream · Rooftop bar · Golden hour");
  assert.equal(setupLine({ shot: null, mood: null, place: null, environment: null, outfitColour: null }, null), "");
});
