import assert from "node:assert/strict";
import { test } from "node:test";
import { bestPosts, cleanProposal, engagementRate, followerTrend, friendlySlot, oneOf, pillarShares, postName, rhythmLine } from "./facts.js";

test("follower trend compares with the reading 28 days earlier", () => {
  const t = followerTrend([
    { day: "2026-11-20", value: 1000 },
    { day: "2026-11-23", value: 1154 },
    { day: "2026-12-20", value: 1240 },
  ]);
  assert.deepEqual(t, { value: 1240, asOf: "2026-12-20", change28: 86 });
});

test("follower trend has no change with a single reading", () => {
  assert.deepEqual(followerTrend([{ day: "2026-12-20", value: 50 }]), { value: 50, asOf: "2026-12-20", change28: null });
  assert.equal(followerTrend([]), null);
});

test("engagement rate needs both totals and some reach", () => {
  assert.equal(engagementRate(48, 1000), 0.048);
  assert.equal(engagementRate(null, 1000), null);
  assert.equal(engagementRate(10, 0), null);
});

test("slot labels read as clock times", () => {
  assert.equal(friendlySlot("Fri 18–21h"), "Fri 6–9 pm");
  assert.equal(friendlySlot("Sun 9–12h"), "Sun 9 am–12 pm");
  assert.equal(friendlySlot("Sat 21–24h"), "Sat 9 pm–12 am");
  assert.equal(friendlySlot("whenever"), "whenever");
});

test("rhythm line cites only computed lifts", () => {
  const facts = {
    postCount: 40,
    postsPerWeek: 3.08,
    bestSlots: [
      { when: "Fri 18–21h", posts: 5, liftVsMedian: 1.84 },
      { when: "Sun 9–12h", posts: 3, liftVsMedian: 1.5 },
      { when: "Mon 6–9h", posts: 2, liftVsMedian: 0.7 },
    ],
  };
  assert.equal(rhythmLine(facts, 10), "3.1 posts a week. Fri 6–9 pm and Sun 9 am–12 pm get 1.8× and 1.5× your median views.");
  assert.equal(rhythmLine({ ...facts, postCount: 4 }, 10), null);
  assert.equal(rhythmLine({ ...facts, bestSlots: [] }, 10), "3.1 posts a week. No time of day stands out yet.");
});

test("pillar shares count each post once and skip unknown numbers", () => {
  const posts = [{ engagements: 50 }, { engagements: 30 }, { engagements: 20 }, { engagements: null }];
  const shares = pillarShares(
    [
      { name: "A", postNumbers: [1, 1, 9] },
      { name: "B", postNumbers: [2, 1] },
      { name: "C", postNumbers: [4] },
    ],
    posts,
  );
  assert.deepEqual(shares, [0.5, 0.3, null]);
  assert.deepEqual(pillarShares([{ name: "A", postNumbers: [1] }], [{ engagements: null }]), [null]);
});

test("a proposal equal to the current text is dropped", () => {
  assert.equal(cleanProposal("bio", "Coffee  first.", " coffee first. "), null);
  assert.equal(cleanProposal("bio", "", "   "), null);
  assert.equal(cleanProposal("audience", "x", "y".repeat(400))?.length, 300);
});

test("oneOf keeps only allowed options", () => {
  assert.equal(oneOf("PHOTO", ["photo", "reel"]), "photo");
  assert.equal(oneOf("carousel", ["photo", "reel"]), null);
  assert.equal(oneOf(undefined, ["photo"]), null);
});

test("best posts rank by engagements then views", () => {
  const p = (title: string, engagements: number | null, views: number | null) => ({ title, caption: null, format: "reel", engagements, views, permalink: null, thumbnail_url: null });
  const ranked = bestPosts([p("a", 10, 900), p("b", 30, 100), p("c", null, null), p("d", 10, 1000)]);
  assert.deepEqual(
    ranked.map((x) => x.title),
    ["b", "d", "a"],
  );
  assert.equal(postName({ title: null, caption: "First line\nsecond" }), "First line");
});
