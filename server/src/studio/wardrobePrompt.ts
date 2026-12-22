import { z } from "zod";
import { OUTFIT_COLOUR_IDS, OUTFIT_COLOURS } from "./presets.js";
import type { AttributeKind } from "./wardrobeSeed.js";

/**
 * Turns wardrobe picks (ids) into the outfit lines of an image prompt, and refuses picks that contradict each other.
 * The web app shows this text as its preview but never writes it. No database here, so it can be tested alone;
 * wardrobe.ts loads the catalog.
 */
export interface PromptItem {
  id: string;
  name: string;
  category: string;
  prompt: string;
  tags: string[];
  canChange: string[];
  spot: string | null;
}
export interface PromptAttribute {
  id: string;
  kind: AttributeKind;
  label: string;
  words: string;
  categories: string[];
  excludes: string[];
}

const Id = z.string().min(1).max(80);
export const MAX_PIECES = 14;
export const CustomOutfit = z
  .object({
    pieces: z
      .array(
        z
          .object({
            id: Id,
            colour: z.enum(OUTFIT_COLOUR_IDS).nullable().optional(),
            fit: Id.nullable().optional(),
            material: Id.nullable().optional(),
            pattern: Id.nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_PIECES),
    /** On: a dress or set may go over a top or bottom, and one top over another. */
    layered: z.boolean(),
  })
  .strict();
export type CustomOutfit = z.infer<typeof CustomOutfit>;
export type Piece = CustomOutfit["pieces"][number];

/** An outfit as the generate routes and the preview take it: a whole one by id, or a custom one. */
export const OutfitPickFields = {
  outfit: z.string().min(1).max(80).nullable().optional(),
  outfitColour: z.enum(OUTFIT_COLOUR_IDS).nullable().optional(),
  outfitCustom: CustomOutfit.nullable().optional(),
  outfitOccasion: z.string().min(1).max(80).nullable().optional(),
};

/** With a hairstyle picked, the outfit must not ask to keep the old one. */
export const keepPerson = (newHair: boolean) =>
  `Change only the clothes${newHair ? " and hair" : ""}. Keep the same face, ${newHair ? "" : "hairstyle, "}body proportions and identity. A clearly adult person, tasteful everyday styling.`;
const WEARS = "The person wears exactly this, unless the scene says otherwise.";
const ATTRIBUTES = ["fit", "material", "pattern"] as const;

export interface Catalog {
  items: Map<string, PromptItem>;
  attributes: Map<string, PromptAttribute>;
}

/** Whether a fit, material or pattern makes sense on this piece ("Low-rise" on a top does not). */
export function suits(item: PromptItem, a: PromptAttribute) {
  return item.canChange.includes(a.kind) && (!a.categories.length || a.categories.includes(item.category)) && !a.excludes.some((t) => item.tags.includes(t));
}

const names = (list: { item: PromptItem }[]) => {
  const n = list.map((x) => x.item.name);
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} and ${n.at(-1)}` : (n[0] ?? "");
};

type Worn = { piece: Piece; item: PromptItem };
function wear(outfit: CustomOutfit, cat: Catalog) {
  const worn: Worn[] = [];
  for (const piece of outfit.pieces) {
    const item = cat.items.get(piece.id);
    if (item) worn.push({ piece, item });
  }
  const of = (category: string) => worn.filter((w) => w.item.category === category);
  return { worn, tops: of("tops"), bottoms: of("bottoms"), dresses: of("dresses"), sets: of("sets"), outerwear: of("outerwear"), footwear: of("footwear"), accessories: of("accessories") };
}

/** What stops this outfit from being drawn, in words for the person, or null when it is fine. */
export function outfitProblem(outfit: CustomOutfit, cat: Catalog): string | null {
  if (!outfit.pieces.length) return "Pick a piece to start your outfit.";
  if (outfit.pieces.some((p) => !cat.items.has(p.id))) return "A piece in this outfit isn't in the wardrobe. Remove it and pick another.";
  if (new Set(outfit.pieces.map((p) => p.id)).size !== outfit.pieces.length) return "The same piece is in this outfit twice. Remove one.";
  const w = wear(outfit, cat);

  for (const [list, what] of [
    [w.dresses, "one dress"],
    [w.sets, "one matching set"],
    [w.bottoms, "one pair of bottoms"],
    [w.outerwear, "one jacket or coat"],
    [w.footwear, "one pair of shoes"],
    [w.accessories.filter((a) => a.item.spot === "hat"), "one hat"],
    [w.accessories.filter((a) => a.item.spot === "glasses"), "one pair of glasses"],
  ] as const) {
    if (list.length > 1) return `An outfit takes ${what}. Remove ${names(list.slice(1))} or ${list[0]!.item.name}.`;
  }
  if (w.dresses.length && w.sets.length) return `This outfit has a dress and a matching set. Remove ${w.dresses[0]!.item.name} or ${w.sets[0]!.item.name}.`;
  if (w.tops.length > 2) return "An outfit takes two tops at most. Remove one.";
  if (!outfit.layered) {
    if (w.tops.length > 1) return "This outfit has two tops. Turn on Layer on purpose, or remove one.";
    if (w.tops.length + w.bottoms.length && w.dresses.length + w.sets.length)
      return `This outfit has a ${w.dresses.length ? "dress" : "matching set"} and separate pieces. Turn on Layer on purpose, or remove one.`;
  }

  for (const { piece, item } of w.worn) {
    if (piece.colour && !item.canChange.includes("colour")) return `${item.name} keeps its own colour. Set its colour to As described.`;
    for (const kind of ATTRIBUTES) {
      const id = piece[kind];
      if (!id) continue;
      const a = cat.attributes.get(id);
      if (!a || a.kind !== kind) return `${item.name} has a ${kind} that isn't in the wardrobe. Set it to As is.`;
      if (!suits(item, a)) return `${item.name} can't be ${a.label.toLowerCase()}. Set its ${kind} to As is.`;
    }
  }
  return null;
}

const colourWords = (id: string | null | undefined) => OUTFIT_COLOURS.find((c) => c.id === id)?.label.toLowerCase();
const bare = (s: string) => s.trim().replace(/[.\s]+$/, "");
const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

function describe({ piece, item }: Worn, cat: Catalog) {
  const changes = [
    piece.colour ? `colour: ${colourWords(piece.colour)}` : "",
    ...ATTRIBUTES.map((kind) => {
      const a = piece[kind] ? cat.attributes.get(piece[kind]!) : undefined;
      return a ? `${kind}: ${a.words}` : "";
    }),
  ].filter(Boolean);
  return { text: `${bare(item.prompt)}${changes.length ? ` (${changes.join("; ")})` : ""}`, changed: changes.length > 0 };
}

const styledFor = (occasion: string | null | undefined, cat: Catalog) => {
  const a = occasion ? cat.attributes.get(occasion) : undefined;
  return a?.kind === "occasion" ? `Styled for ${a.words}.` : "";
};

/** The outfit line for a custom outfit. Call outfitProblem first. */
export function customOutfitLine(outfit: CustomOutfit, occasion: string | null | undefined, cat: Catalog): string {
  const w = wear(outfit, cat);
  const say = (x: Worn) => describe(x, cat).text;
  const whole = w.dresses[0] ?? w.sets[0];
  // The newest top goes on top: pieces are kept in the order they were picked.
  const tops = [...w.tops].reverse();
  const main = whole ?? tops[0];
  const under = whole ? [...tops, ...w.bottoms] : tops.slice(1);
  const parts = [
    ...w.outerwear.map(say),
    main ? `${say(main)}${under.length ? `, layered on purpose over: ${under.map((u) => lower(say(u))).join("; ")}` : ""}` : "",
    ...(whole ? [] : w.bottoms.map(say)),
    // Never leave half the outfit to chance.
    !whole && !w.tops.length && !w.bottoms.length ? "The rest of the outfit is plain, simple everyday clothes that suit these pieces" : "",
    !whole && !w.tops.length && w.bottoms.length ? "On top, a plain simple t-shirt" : "",
    !whole && w.tops.length && !w.bottoms.length ? "Below, plain simple trousers" : "",
    ...w.footwear.map(say),
    w.accessories.length ? `Accessories: ${w.accessories.map((x) => lower(say(x))).join("; ")}` : "",
  ].filter(Boolean);
  const changed = w.worn.some((x) => describe(x, cat).changed);
  return [...parts.map((p) => `${p}.`), styledFor(occasion, cat), changed ? "Details in brackets replace any named before them." : "", WEARS].filter(Boolean).join(" ");
}

/** The outfit line for a whole outfit: an aesthetic or one of the ready-made ones. */
export function presetOutfitLine(prompt: string, colour: string | null | undefined, occasion: string | null | undefined, cat: Pick<Catalog, "attributes">): string {
  const c = colourWords(colour);
  return [prompt.trim(), c ? `Main colour: ${c}, replacing any main colour named here.` : "", styledFor(occasion, cat as Catalog), WEARS].filter(Boolean).join(" ");
}
