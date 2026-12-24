import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { HAIR_COLOURS, hairText } from "./hairPrompt.js";
import { HAIR_GROUPS, SEED_HAIR } from "./hairSeed.js";

const style = (id: string) => {
  const s = SEED_HAIR.find((h) => h.id === id)!;
  return { prompt: s.prompt, canChange: s.can_change as string[] };
};

test("35 hairstyles, each with its own id and sample photo, in every group", () => {
  assert.equal(SEED_HAIR.length, 35);
  assert.equal(new Set(SEED_HAIR.map((h) => h.id)).size, 35);
  assert.deepEqual(HAIR_GROUPS.map((g) => SEED_HAIR.filter((h) => h.group_name === g).length), [10, 5, 5, 5, 5, 5]);
  for (const h of SEED_HAIR) assert.ok(existsSync(new URL(`../../../web/public${h.sample}`, import.meta.url)), h.sample);
});

test("a hairstyle goes in word for word and replaces the character's own", () => {
  const t = hairText(style("long-waves"), {}, true);
  assert.equal(t.line, "Waist-length hair worn loose in soft S-shaped waves, centre part, long curtain bangs.");
  assert.equal(t.keep, "This hairstyle replaces any hair described above or shown in the reference photos. Keep the same face, skin tone, build and hair colour.");
  assert.equal(hairText(style("long-waves"), {}, false).keep, null);
});

test("a new colour is not contradicted by keeping the old one", () => {
  const t = hairText(style("messy-bun"), { hairColour: "copper", hairBangs: "none" }, true);
  assert.match(t.line, /Hair colour: copper red, .* Bangs: none/);
  assert.match(t.keep!, /Keep the same face, skin tone and build\.$/);
  assert.equal(t.colour, true);
});

test("bangs are left out of a style that has no place for them", () => {
  assert.doesNotMatch(hairText(style("wet-look"), { hairBangs: "curtain" }, true).line, /Bangs:/);
});

test("24 hair colours, each its own; the first ten keep their ids, which drafts store", () => {
  assert.equal(HAIR_COLOURS.length, 24);
  for (const key of ["id", "label", "hex", "words"] as const) assert.equal(new Set(HAIR_COLOURS.map((c) => c[key])).size, 24, key);
  for (const id of ["black", "dark-brown", "chestnut", "caramel", "honey-blonde", "platinum", "copper", "burgundy", "rose-pink", "ash-grey"]) assert.ok(HAIR_COLOURS.some((c) => c.id === id), id);
  for (const c of HAIR_COLOURS) assert.match(hairText(style("long-waves"), { hairColour: c.id }, true).line, new RegExp(`Hair colour: ${c.words}, replacing`));
});
