import assert from "node:assert/strict";
import { test } from "node:test";
import { keyWords, looksSame, plainTitle, sameLength, sameTitle, similarTitle } from "./match.js";

/** Whether two videos are the same, or tell a similar story, by title and length alone (Figma 110). */

test("a title is compared without capitals, accents or punctuation", () => {
  assert.equal(plainTitle("  What’s  Special About This NEW Bée?! "), "what s special about this new bee");
  assert.ok(sameTitle("What Was the First .com Name?", "what was the first com name"));
  assert.ok(!sameTitle("What Was the First .com Name?", "What Was the First .org Name?"));
  assert.ok(!sameTitle("???", "!!!"), "nothing left to compare is never the same");
  assert.ok(!sameTitle(null, null));
});

test("lengths within a second are the same; an unknown length never is", () => {
  assert.ok(sameLength(58, 58.9));
  assert.ok(!sameLength(58, 59.2));
  assert.ok(!sameLength(null, 58));
  assert.ok(!sameLength(58, null));
});

test("the same video needs both the title and the length", () => {
  const movie = { title: "What Is Hiding in Moon Dust?", durationSec: 62 };
  assert.ok(looksSame(movie, { title: "what is hiding in moon dust", durationSec: 62.4 }));
  assert.ok(!looksSame(movie, { title: "What Is Hiding in Moon Dust?", durationSec: 480 }), "the full episode is another video");
  assert.ok(!looksSame(movie, { title: "What Is Hiding in Moon Dust?", durationSec: null }));
  assert.ok(!looksSame(movie, { title: "What Is Hiding in Mars Dust?", durationSec: 62 }));
});

test("key words leave out the small ones", () => {
  assert.deepEqual([...keyWords("How Did Wallabies Reach This Island?")], ["wallabies", "reach", "island"]);
});

test("a similar story shares most of its key words, and at least two", () => {
  assert.ok(similarTitle("How Did Wallabies Reach This Island?", "Wallabies reach a remote island (full story)"));
  assert.ok(similarTitle("What Is Hiding in Moon Dust?", "Moon dust is hiding something"));
  assert.ok(!similarTitle("How Did Wallabies Reach This Island?", "How Did Rabbits Reach Australia?"), "one shared word is not a story");
  assert.ok(!similarTitle("What Is This?", "What Is That?"), "small words alone never match");
  assert.ok(!similarTitle("Wallabies", "Wallabies"), "one key word is too little to go by");
  assert.ok(!similarTitle(null, "Moon dust"));
});
