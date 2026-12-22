import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetLevel, daysIn, MONTH, monthAndDay, paceUsd, sharePct } from "./month.js";

test("the month follows the workspace time zone, not UTC", () => {
  const lateUtc = new Date("2026-12-31T18:30:00Z"); // already 1 January in Manila
  assert.deepEqual(monthAndDay(lateUtc, "Asia/Manila"), { month: "2027-01", day: 1 });
  assert.deepEqual(monthAndDay(lateUtc, "UTC"), { month: "2026-12", day: 31 });
});

test("month format and lengths", () => {
  assert.ok(MONTH.test("2026-12"));
  assert.ok(!MONTH.test("2026-13"));
  assert.ok(!MONTH.test("2026-1"));
  assert.equal(daysIn("2026-12"), 31);
  assert.equal(daysIn("2028-02"), 29);
});

test("budget level: none without a budget, warn from the chosen percent, over at the budget", () => {
  assert.equal(budgetLevel(50, 0, 80), "none");
  assert.equal(budgetLevel(10.16, 25, 80), "ok");
  assert.equal(budgetLevel(20, 25, 80), "warn");
  assert.equal(budgetLevel(25, 25, 80), "over");
  assert.equal(budgetLevel(31, 25, 80), "over");
});

test("pace is only for the current month", () => {
  assert.equal(paceUsd(10, "2026-12", { month: "2026-12", day: 10 }), 31);
  assert.equal(paceUsd(10, "2026-11", { month: "2026-12", day: 10 }), null);
  assert.equal(paceUsd(0, "2026-12", { month: "2026-12", day: 10 }), null);
});

test("a small real share shows as 1%, not 0%", () => {
  assert.equal(sharePct(0.01, 10), 1);
  assert.equal(sharePct(6.22, 10.16), 61);
  assert.equal(sharePct(0, 10), 0);
});
