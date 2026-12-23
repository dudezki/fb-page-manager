import assert from "node:assert/strict";
import { test } from "node:test";
import { isDue, lastDue, weekAfter } from "./schedule.js";

const TZ = "Asia/Manila"; // UTC+8, no daylight saving
const sunday6pm = { weekday: 0, hour: 18 };
const at = (s: string) => new Date(s);

test("the last time it came round: today once the hour has passed, otherwise a week ago", () => {
  // Sunday 27 December 2026, 6 PM in Manila is 10:00 UTC.
  assert.equal(lastDue(sunday6pm, at("2026-12-27T10:00:00Z"), TZ).toISOString(), "2026-12-27T10:00:00.000Z");
  assert.equal(lastDue(sunday6pm, at("2026-12-27T09:59:00Z"), TZ).toISOString(), "2026-12-20T10:00:00.000Z");
  assert.equal(lastDue(sunday6pm, at("2026-12-30T00:00:00Z"), TZ).toISOString(), "2026-12-27T10:00:00.000Z");
  // Across a month and a year.
  assert.equal(lastDue({ weekday: 6, hour: 0 }, at("2027-01-01T12:00:00Z"), TZ).toISOString(), "2026-12-25T16:00:00.000Z");
});

test("keeps its local hour when the clocks change", () => {
  const ny = "America/New_York"; // clocks go back on 1 November 2026
  assert.equal(lastDue(sunday6pm, at("2026-10-26T12:00:00Z"), ny).toISOString(), "2026-10-25T22:00:00.000Z");
  assert.equal(lastDue(sunday6pm, at("2026-11-02T12:00:00Z"), ny).toISOString(), "2026-11-01T23:00:00.000Z");
});

test("due once: after it was switched on and since its last run", () => {
  const now = at("2026-12-27T10:04:00Z");
  assert.equal(isDue(sunday6pm, [at("2026-12-23T00:00:00Z"), null], now, TZ), true);
  assert.equal(isDue(sunday6pm, [at("2026-12-23T00:00:00Z"), at("2026-12-20T10:01:00Z")], now, TZ), true);
  assert.equal(isDue(sunday6pm, [at("2026-12-23T00:00:00Z"), at("2026-12-27T10:01:00Z")], now, TZ), false, "already ran");
  assert.equal(isDue(sunday6pm, [at("2026-12-27T10:02:00Z"), null], now, TZ), false, "switched on after the hour");
});

test("plans from tomorrow, by the Page's own day", () => {
  assert.equal(weekAfter(at("2026-12-27T10:00:00Z"), TZ), "2026-12-28");
  assert.equal(weekAfter(at("2026-12-27T17:00:00Z"), TZ), "2026-12-29"); // already Monday in Manila
  assert.equal(weekAfter(at("2026-12-31T10:00:00Z"), TZ), "2027-01-01");
});
