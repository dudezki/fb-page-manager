import assert from "node:assert/strict";
import { test } from "node:test";
import { scheduleTimeProblem } from "./scheduleWindow.js";

const now = Date.parse("2026-12-22T10:00:00Z");
const inMin = (m: number) => new Date(now + m * 60_000);

test("a time from 11 minutes to 29 days ahead can be scheduled", () => {
  assert.equal(scheduleTimeProblem(inMin(11), now), null);
  assert.equal(scheduleTimeProblem(inMin(29 * 24 * 60), now), null);
});

test("too early, past, too far and invalid times say why", () => {
  assert.match(scheduleTimeProblem(inMin(10), now)!, /at least 11 minutes/);
  assert.match(scheduleTimeProblem(inMin(-60), now)!, /at least 11 minutes/);
  assert.match(scheduleTimeProblem(inMin(29 * 24 * 60 + 1), now)!, /29 days/);
  assert.match(scheduleTimeProblem(new Date("nope"), now)!, /Pick a date/);
});
