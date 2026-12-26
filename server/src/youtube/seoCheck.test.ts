import assert from "node:assert/strict";
import { test } from "node:test";
// The check lives with the screen that shows it; it has no imports, so it runs here too.
import { joinDescription, mainWords, seoCheck, splitDescription } from "../../../web/src/lib/seoCheck.js";

const GOOD = {
  title: "Night market street food tour: 7 stalls under $3",
  description: `A street food tour of the Saturday night market: seven stalls, everything under $3.\nGrilled skewers, mango sticky rice and the noodle stall with the longest queue.\n\n${"More about the market and how to get there. ".repeat(3)}`,
  hashtags: ["#nightmarket", "#streetfood", "#shorts"],
  tags: ["night market", "street food tour", "cheap eats", "food vlog", "mango sticky rice"],
};

test("the search check: a fixed checklist out of 100, one line for each field that needs work", () => {
  assert.deepEqual(seoCheck(GOOD), { score: 100, issues: {}, good: true });

  // Nothing but a weak title: 5 for not shouting, 5 for not being a twin, 10 for two hashtags.
  const weak = seoCheck({ title: "Vlog part 3 🔥 #fyp #viral", description: "part 3!", hashtags: ["#fyp", "#viral"], tags: [] });
  assert.equal(weak.score, 20);
  assert.equal(weak.good, false);
  assert.deepEqual(Object.keys(weak.issues), ["title", "description", "hashtags", "tags"]);
  assert.match(weak.issues.title!, /^Short for search/);
  assert.match(weak.issues.description!, /^Too short/);
  assert.match(weak.issues.hashtags!, /^Only general hashtags/);
  assert.match(weak.issues.tags!, /^No tags yet/);

  // Each check takes its own points, and the first failed one of a field is its line.
  const lose = (o: object) => seoCheck({ ...GOOD, ...o });
  assert.deepEqual([lose({ title: `${GOOD.title} and a great many more words than search will ever show` }).score, lose({ title: `${GOOD.title} and a great many more words than search will ever show` }).issues.title], [90, "Search cuts titles off after about 70 characters."]);
  assert.equal(lose({ title: "NIGHT MARKET STREET FOOD TOUR: 7 STALLS" }).score, 95);
  assert.equal(lose({ title: "Night market street food tour 🔥🔥🔥 so good" }).score, 95);
  assert.deepEqual([lose({ otherTitles: ["  NIGHT market street food tour: 7 stalls under $3 "] }).score, lose({ otherTitles: ["Another one"] }).score], [95, 100]);
  assert.equal(lose({ description: "A street food tour of the night market." }).score, 85);
  assert.deepEqual([lose({ description: `Welcome back to the channel!\nSmash that button.\n\n${GOOD.description}` }).score, lose({ description: "" }).issues.description], [85, "No description. The first two lines show in search results."]);
  assert.deepEqual([lose({ hashtags: [] }).score, lose({ hashtags: ["#a1", "#b2", "#c3", "#d4"] }).issues.hashtags, lose({ hashtags: ["#FYP", "#Shorts"] }).score], [85, "More than three. YouTube shows the first three above the title.", 95]);
  assert.deepEqual([lose({ tags: [] }).score, lose({ tags: ["night market"] }).issues.tags, lose({ tags: Array.from({ length: 16 }, (_, i) => `market ${i}`) }).score, lose({ tags: ["one", "two", "three", "four", "five"] }).score], [75, "Only 1. Aim for 5 to 15 tags.", 90, 95]);
  // The title's words may be in the tags instead of the description.
  assert.equal(lose({ description: "x".repeat(200) }).issues.title, undefined);

  // Main words: no filler, no hashtags, no bare numbers; accents and other scripts count.
  assert.deepEqual(mainWords("The Café tour, part 3 of 7 #shorts"), ["cafe", "tour"]);
  assert.deepEqual(mainWords("夜市 美食"), ["夜市", "美食"]);
  assert.equal(seoCheck({ ...GOOD, title: "Vlog part 3" }).issues.title, "Short for search. Aim for 30 to 70 characters, leading with the words people search for.");
});

test("a description is shown as its text and its hashtags, and put back with the hashtags under it", () => {
  assert.deepEqual(splitDescription("#opm #ballad\r\nA song at night.\n\n\n\nSecond #inline paragraph.\n#OPM #night"), { body: "A song at night.\n\nSecond #inline paragraph.", hashtags: ["#opm", "#ballad", "#night"] });
  assert.deepEqual(splitDescription(""), { body: "", hashtags: [] });
  assert.equal(joinDescription(" A song. ", ["#opm", "#night"]), "A song.\n\n#opm #night");
  assert.equal(joinDescription("A song.", []), "A song.");
  assert.equal(joinDescription("", ["#opm"]), "#opm");
});
