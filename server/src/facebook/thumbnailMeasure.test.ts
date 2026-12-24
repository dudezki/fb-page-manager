import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY_MS, measure, rate, totalAt, type Peer, type Total } from "./thumbnailMeasure.js";

const C = Date.parse("2026-12-16T09:00:00Z");
/** Running totals saved every 24 hours from `first` to `last` days around the change. */
const saved = (perDay: (day: number) => number, first = -9, last = 9): Total[] => {
  const out: Total[] = [];
  let views = 1000;
  for (let d = first; d <= last; d++) {
    out.push({ at: C + d * DAY_MS, views });
    views += perDay(d);
  }
  return out;
};
const steps = (before: number, after: number) => (d: number) => (d < 0 ? before : after);
/** Three others whose views faded to `kept` of what they were. */
const peers = (kept: number, n = 3): Peer[] => Array.from({ length: n }, () => ({ publishedAt: C - 20 * DAY_MS, series: saved(steps(100, 100 * kept)) }));
const run = (o: Partial<Parameters<typeof measure>[0]> = {}) =>
  measure({ series: saved(steps(210, 240)), publishedAt: C - 20 * DAY_MS, changedAt: C, previous: null, next: null, peers: peers(0.83), now: C + 8 * DAY_MS, ...o });

test("a total between two saved ones is estimated, but never across a long gap", () => {
  const s = [{ at: 0, views: 100 }, { at: DAY_MS, views: 200 }, { at: 6 * DAY_MS, views: 900 }];
  assert.equal(totalAt(s, DAY_MS / 2), 150);
  assert.equal(totalAt(s, 3 * DAY_MS), null);
  assert.equal(totalAt(s, 7 * DAY_MS), null);
  assert.equal(totalAt(s, -1), null);
  assert.equal(rate([{ at: 0, views: 100 }, { at: DAY_MS, views: 90 }], 0, DAY_MS), 0, "a corrected total is no views, not fewer than none");
});

test("the result compares with how similar videos faded, not with the days before", () => {
  const r = run()!;
  assert.equal(r.outcome, "better");
  assert.equal(Math.round(r.expected!), 174);
  assert.equal(Math.round(r.after!), 240);
  assert.equal(run({ series: saved(steps(210, 174)) })!.outcome, "same", "fading like the rest is no change");
  assert.equal(run({ series: saved(steps(210, 120)) })!.outcome, "worse");
});

test("a gap under 15% is no clear change, on both sides", () => {
  const with_ = (after: number) => run({ series: saved(steps(100, after)), peers: peers(1) })!.outcome;
  assert.deepEqual([114, 115, 86, 85].map(with_), ["same", "better", "same", "worse"]);
});

test("what can't be told says why", () => {
  assert.equal(run({ series: saved(steps(210, 240), -5) })!.outcome, "no_before");
  assert.equal(run({ publishedAt: C - 3 * DAY_MS })!.outcome, "no_before");
  assert.equal(run({ series: saved(steps(4, 6)) })!.outcome, "few_views");
  assert.equal(run({ peers: peers(0.83, 2) })!.outcome, "no_peers");
  assert.equal(run({ peers: peers(0.83).map((p) => ({ ...p, publishedAt: C - 80 * DAY_MS })) })!.outcome, "no_peers", "much older videos fade differently");
  assert.equal(run({ next: C + DAY_MS / 2 })!.outcome, "too_short");
});

test("it waits for the days after, then gives up when Facebook stops counting", () => {
  assert.equal(run({ series: saved(steps(210, 240), -9, 3), now: C + 3 * DAY_MS }), null);
  assert.equal(run({ series: saved(steps(210, 240), -9, 6), now: C + 7.5 * DAY_MS }), null);
  assert.equal(run({ series: saved(steps(210, 240), -9, 3), now: C + 11 * DAY_MS })!.outcome, "no_views");
  assert.equal(run({ series: saved(steps(210, 240), -5, 0), now: C })!.outcome, "no_before", "known at once");
});

test("another change closes the first with the days it had, and starts the second's days before", () => {
  const next = run({ next: C + 3 * DAY_MS, now: C + 4 * DAY_MS })!;
  assert.deepEqual([next.outcome, next.afterDays], ["better", 3]);
  const second = run({ previous: C - 2 * DAY_MS, series: saved((d) => (d < -2 ? 900 : d < 0 ? 100 : 130)), peers: peers(1) })!;
  assert.deepEqual([second.before, second.outcome], [100, "better"]);
});
