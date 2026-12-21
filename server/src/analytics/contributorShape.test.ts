import assert from "node:assert/strict";
import { test } from "node:test";
import { shapeContributors, type ContributorRow } from "./contributorShape.js";

const row = (over: Partial<ContributorRow>): ContributorRow => ({
  id: "u",
  name: "Someone",
  role: "contributor",
  published: 0,
  scheduled: 0,
  waiting: 0,
  failed: 0,
  removed: 0,
  views: null,
  movies_with_views: 0,
  spend_usd: null,
  ...over,
});

test("uploads is the sum of every status count, removed included", () => {
  const [c] = shapeContributors([row({ published: 3, scheduled: 1, waiting: 2, failed: 1, removed: 2 })]);
  assert.equal(c!.uploads, 9);
  assert.equal(c!.removed, 2);
});

test("views per movie divides by movies that have a view count, not by all published", () => {
  const [c] = shapeContributors([row({ published: 4, views: 900, movies_with_views: 3 })]);
  assert.equal(c!.views, 900);
  assert.equal(c!.viewsPerMovie, 300);
});

test("no view data stays null instead of reading as zero", () => {
  const [c] = shapeContributors([row({ published: 2, views: null, movies_with_views: 0 })]);
  assert.equal(c!.views, null);
  assert.equal(c!.viewsPerMovie, null);
});

test("most uploads first, ties by name, people with no uploads last", () => {
  const out = shapeContributors([
    row({ id: "idle", name: "Ada" }),
    row({ id: "b", name: "Zed", published: 2 }),
    row({ id: "a", name: "Bea", waiting: 2 }),
    row({ id: "top", name: "Mo", published: 5 }),
  ]);
  assert.deepEqual(
    out.map((c) => c.id),
    ["top", "a", "b", "idle"],
  );
});

test("AI spend comes back as a number, and no spend reads as zero", () => {
  const [a, b] = shapeContributors([row({ id: "a", name: "A", spend_usd: "1.84000" }), row({ id: "b", name: "B" })]);
  assert.equal(a!.spendUsd, 1.84);
  assert.equal(b!.spendUsd, 0);
});
