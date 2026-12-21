import assert from "node:assert/strict";
import { test } from "node:test";
import { agentWindowLeftMs, findGaps, hasGap, HUMAN_AGENT_WINDOW_MS, REPLY_WINDOW_MS, windowLeftMs } from "./text.js";

test("finds short bracketed gaps", () => {
  assert.deepEqual(findGaps("Haha it's [café name] in Maginhawa! Open until [closing time]."), ["café name", "closing time"]);
  assert.equal(hasGap("It costs [price] po"), true);
});

test("ignores text without gaps, markdown links and long asides", () => {
  assert.equal(hasGap("Thank you! It's my Pentax K1000 haha"), false);
  assert.equal(hasGap("See [the menu](https://example.com)"), false);
  assert.equal(hasGap(`[${"x".repeat(60)}]`), false);
  assert.equal(hasGap("empty [] brackets"), false);
});

test("reply window counts down from the last fan message", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  assert.equal(windowLeftMs(null, now), 0);
  assert.equal(windowLeftMs(new Date(now - 3 * 3600_000), now), REPLY_WINDOW_MS - 3 * 3600_000);
  assert.equal(windowLeftMs("2026-12-19T12:00:00Z", now), 0);
  assert.equal(windowLeftMs("not a date", now), 0);
});

test("the human agent window runs 7 days from the person's last message", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  assert.equal(agentWindowLeftMs(null, now), 0);
  assert.equal(agentWindowLeftMs(new Date(now - 2 * 86400_000), now), HUMAN_AGENT_WINDOW_MS - 2 * 86400_000);
  assert.equal(windowLeftMs(new Date(now - 2 * 86400_000), now), 0);
  assert.equal(agentWindowLeftMs(new Date(now - 8 * 86400_000), now), 0);
});
