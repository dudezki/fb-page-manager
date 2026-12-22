import assert from "node:assert/strict";
import { test } from "node:test";
import { type Catalog, CustomOutfit, customOutfitLine, outfitProblem, type Piece, presetOutfitLine, suits } from "./wardrobePrompt.js";
import { CATEGORIES, LEGACY_OUTFITS, SEED_ATTRIBUTES, SEED_ITEMS, SEED_OUTFITS } from "./wardrobeSeed.js";

const cat: Catalog = {
  items: new Map(SEED_ITEMS.map((i) => [i.id, { ...i, canChange: i.can_change }])),
  attributes: new Map(SEED_ATTRIBUTES.map((x) => [x.id, x])),
};
const wear = (pieces: (string | Piece)[], layered = false): CustomOutfit => ({ pieces: pieces.map((p) => (typeof p === "string" ? { id: p } : p)), layered });
const line = (pieces: (string | Piece)[], layered = false, occasion: string | null = null) => customOutfitLine(wear(pieces, layered), occasion, cat);
const problem = (pieces: (string | Piece)[], layered = false) => outfitProblem(wear(pieces, layered), cat);

test("the catalog starts with everything that was asked for", () => {
  const count = (c: string) => SEED_ITEMS.filter((i) => i.category === c).length;
  assert.deepEqual(CATEGORIES.map((c) => count(c.id)), [20, 21, 12, 12, 9, 13, 18]);
  assert.equal(SEED_OUTFITS.filter((x) => x.kind === "aesthetic").length, 25);
  const kinds = (k: string) => SEED_ATTRIBUTES.filter((x) => x.kind === k).length;
  assert.deepEqual([kinds("fit"), kinds("material"), kinds("pattern"), kinds("occasion")], [10, 12, 10, 15]);
});

test("every id is unique, and every tag, occasion and material points at something real", () => {
  for (const list of [SEED_ITEMS, SEED_OUTFITS, SEED_ATTRIBUTES]) {
    assert.equal(new Set(list.map((x) => x.id)).size, list.length);
    for (const x of list) assert.match(x.id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  }
  const aesthetics = new Set(SEED_OUTFITS.filter((x) => x.kind === "aesthetic").map((x) => x.id));
  const of = (k: string) => new Set(SEED_ATTRIBUTES.filter((x) => x.kind === k).map((x) => x.id));
  for (const i of SEED_ITEMS) {
    assert.ok(i.prompt && i.tags.length && i.aesthetics.length && i.occasions.length, i.id);
    for (const x of i.aesthetics) assert.ok(aesthetics.has(x), `${i.id}: ${x}`);
    for (const x of i.occasions) assert.ok(of("occasion").has(x), `${i.id}: ${x}`);
    for (const x of i.materials) assert.ok(of("material").has(x), `${i.id}: ${x}`);
    for (const x of i.can_change) assert.ok(["colour", "fit", "material", "pattern"].includes(x), `${i.id}: ${x}`);
    assert.equal(i.category === "accessories", !!i.spot, i.id);
  }
  for (const x of SEED_OUTFITS) for (const oc of x.occasions) assert.ok(of("occasion").has(oc), `${x.id}: ${oc}`);
});

test("the 40 outfits saved on old posts keep their ids and wording", () => {
  assert.equal(LEGACY_OUTFITS.length, 40);
  const trench = LEGACY_OUTFITS.find((x) => x.id === "trench-coat")!;
  assert.equal(presetOutfitLine(trench.prompt, null, null, cat), "Belted trench coat, knit top, jeans, ankle boots. The person wears exactly this, unless the scene says otherwise.");
  assert.match(presetOutfitLine(trench.prompt, "cream", null, cat), /Main colour: cream, replacing/);
  assert.match(presetOutfitLine(trench.prompt, null, "office", cat), /Styled for the office\./);
  // The old Cottagecore outfit is not the new aesthetic, and the gown no longer changes the hair.
  assert.match(LEGACY_OUTFITS.find((x) => x.id === "cottagecore")!.prompt, /prairie dress/);
  assert.match(SEED_OUTFITS.find((x) => x.id === "cottagecore-aesthetic")!.prompt, /Floral sundress/);
  assert.doesNotMatch(LEGACY_OUTFITS.find((x) => x.id === "evening-gown")!.prompt, /hair/);
});

test("a custom outfit lists its pieces, changes in brackets, then the occasion", () => {
  assert.equal(
    line([{ id: "baby-tee", colour: "pink", material: "ribbed-cotton" }, { id: "baggy-jeans", fit: "low-rise" }, "sunglasses", { id: "retro-sneakers", colour: "white" }, "shoulder-bag"], false, "shopping"),
    "Fitted short-sleeved cropped cotton t-shirt (colour: pink; material: ribbed cotton). Loose-fitting relaxed denim jeans (fit: low-rise). Vintage-inspired athletic sneakers (colour: white). " +
      "Accessories: fashionable minimalist sunglasses; compact fashionable shoulder bag. Styled for shopping. Details in brackets replace any named before them. The person wears exactly this, unless the scene says otherwise.",
  );
  assert.match(line(["leather-jacket", "slip-dress"]), /^Contemporary faux leather jacket\. Elegant satin/);
  assert.doesNotMatch(line(["slip-dress"]), /brackets/);
});

test("half an outfit is completed with something plain", () => {
  assert.match(line(["tube-top"]), /opaque daywear.*Below, plain simple trousers\./);
  assert.match(line(["leggings"]), /On top, a plain simple t-shirt\./);
  assert.match(line(["bucket-hat"]), /The rest of the outfit is plain, simple everyday clothes/);
  assert.doesNotMatch(line(["linen-co-ord"]), /plain/);
});

test("contradictions are refused, unless layered on purpose", () => {
  assert.equal(problem(["baby-tee", "baggy-jeans", "retro-sneakers", "belt", "bracelet", "shoulder-bag"]), null);
  assert.match(problem(["slip-dress", "baby-tee"])!, /a dress and separate pieces\. Turn on Layer on purpose/);
  assert.match(problem(["linen-co-ord", "baggy-jeans"])!, /a matching set and separate pieces/);
  assert.match(problem(["sweater-vest", "button-down-shirt"])!, /two tops/);
  assert.equal(problem(["slip-dress", "baby-tee"], true), null);
  assert.equal(problem(["button-down-shirt", "sweater-vest"], true), null);
  assert.equal(
    line([{ id: "slip-dress", colour: "cream" }, { id: "baby-tee", colour: "white" }], true),
    "Elegant satin spaghetti-strap dress (colour: cream), layered on purpose over: fitted short-sleeved cropped cotton t-shirt (colour: white). Details in brackets replace any named before them. The person wears exactly this, unless the scene says otherwise.",
  );
  assert.match(line(["button-down-shirt", "sweater-vest"], true), /^Sleeveless knitted sweater vest, layered on purpose over: classic/);
});

test("some things never go together, layered or not", () => {
  for (const pair of [
    ["slip-dress", "maxi-dress"],
    ["slip-dress", "linen-co-ord"],
    ["baggy-jeans", "leggings"],
    ["loafers", "slides"],
    ["bucket-hat", "baseball-cap"],
    ["sunglasses", "reading-glasses"],
    ["trench-coat", "windbreaker"],
  ])
    assert.ok(problem(pair, true), pair.join(" + "));
  assert.match(problem(["baby-tee", "baby-tee"], true)!, /twice/);
  assert.match(problem(["nope"])!, /isn't in the wardrobe/);
});

test("a change has to suit the piece", () => {
  assert.match(problem([{ id: "oversized-tee", fit: "fitted" }])!, /Oversized Tee can't be fitted/);
  assert.match(problem([{ id: "baby-tee", fit: "low-rise" }])!, /can't be low-rise/);
  assert.match(problem([{ id: "denim-jacket", material: "linen" }])!, /can't be linen/);
  assert.match(problem([{ id: "white-sneakers", colour: "red" }])!, /keeps its own colour/);
  assert.match(problem([{ id: "baby-tee", fit: "cotton" }])!, /isn't in the wardrobe/);
  // Nothing in the starting catalog offers a change its own check would refuse.
  for (const item of cat.items.values())
    for (const x of cat.attributes.values()) if (x.kind !== "occasion" && suits(item, x)) assert.equal(problem([{ id: item.id, [x.kind]: x.id }]), null);
});

test("an outfit from the browser is ids only", () => {
  assert.ok(CustomOutfit.safeParse(wear(["baby-tee"])).success);
  assert.ok(!CustomOutfit.safeParse({ pieces: [], layered: false }).success);
  assert.ok(!CustomOutfit.safeParse({ pieces: [{ id: "baby-tee", prompt: "anything" }], layered: false }).success);
  assert.ok(!CustomOutfit.safeParse({ pieces: [{ id: "baby-tee", colour: "neon" }], layered: false }).success);
});
