import { randomUUID } from "node:crypto";
import { z } from "zod";
import { one, q } from "../db.js";
import { currentWorkspace } from "../workspace.js";
import { resolveImageModel } from "../facebook/imageModelList.js";
import { drawWith, ImageModelError, imageMime } from "../facebook/imageModels.js";
import { recordSpend } from "../spend/spend.js";
import { type HairPick, HAIR_BANGS, HAIR_COLOURS, type HairText, hairText } from "./hairPrompt.js";
import { HAIR_CHANGES, HAIR_GROUPS } from "./hairSeed.js";
import { type Catalog, CustomOutfit, customOutfitLine, keepPerson, outfitProblem, presetOutfitLine } from "./wardrobePrompt.js";
import { CATEGORIES, CHANGES, SPOTS, slug, type AttributeKind } from "./wardrobeSeed.js";

/**
 * The wardrobe catalog (Figma 43, 44): clothing pieces, whole outfits, their attributes and hairstyles, kept in the database and edited
 * in Settings → Wardrobe. The built-in entries (no workspace_id) are shared by every workspace
 * and edited by the platform's admin only; an outfit someone saves belongs to their workspace. None belongs to a Page or a character. Entries are archived, never
 * deleted, because drafts and posts store their ids. wardrobePrompt.ts writes the prompt text.
 */
export class WardrobeError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface WardrobeItem {
  id: string;
  name: string;
  category: string;
  prompt: string;
  tags: string[];
  /** Aesthetics it is tagged with (outfit ids). A label for finding it, never a limit. */
  aesthetics: string[];
  occasions: string[];
  materials: string[];
  canChange: string[];
  spot: string | null;
  image: string | null;
  archived: boolean;
}
export interface WardrobeOutfit {
  id: string;
  kind: "aesthetic" | "outfit" | "saved";
  name: string;
  group: string;
  prompt: string | null;
  custom: CustomOutfit | null;
  /** The occasion a saved outfit was built for. */
  occasion: string | null;
  tags: string[];
  occasions: string[];
  image: string | null;
  archived: boolean;
  /** Made from the workspace's own photo (ownPresets.ts). */
  own: boolean;
}
export interface WardrobeAttribute {
  id: string;
  kind: AttributeKind;
  label: string;
  words: string;
  categories: string[];
  excludes: string[];
  archived: boolean;
}

export interface WardrobeHair {
  id: string;
  name: string;
  group: string;
  prompt: string;
  tags: string[];
  canChange: string[];
  image: string | null;
  archived: boolean;
  /** Made from the workspace's own photo (ownPresets.ts). */
  own: boolean;
}

/** Where outfits and hairstyles made from the workspace's own photos are listed. No other entry can use it. */
export const OWN_GROUP = "Yours";
export const OWN_ID = /^own-[0-9a-f-]{36}$/;
const NOT_OWN = "“Yours” is for what you add from a photo.";

type Row = Record<string, unknown>;
const imageUrl = (type: Pictured, r: Row) => (r.image_at ? `/api/wardrobe/${type}/${encodeURIComponent(r.id as string)}/image?v=${(r.image_at as Date).getTime()}` : null);

const ITEM_COLS = "id, name, category, prompt, tags, aesthetics, occasions, materials, can_change, spot, image_at, archived_at";
const itemRow = (r: Row): WardrobeItem => ({
  id: r.id as string,
  name: r.name as string,
  category: r.category as string,
  prompt: r.prompt as string,
  tags: r.tags as string[],
  aesthetics: r.aesthetics as string[],
  occasions: r.occasions as string[],
  materials: r.materials as string[],
  canChange: r.can_change as string[],
  spot: (r.spot as string | null) ?? null,
  image: imageUrl("items", r),
  archived: !!r.archived_at,
});
const OUTFIT_COLS = "id, kind, name, group_name, prompt, custom, occasion, tags, occasions, sample, image_at, archived_at";
const outfitRow = (r: Row): WardrobeOutfit => ({
  id: r.id as string,
  kind: r.kind as WardrobeOutfit["kind"],
  name: r.name as string,
  group: r.group_name as string,
  prompt: (r.prompt as string | null) ?? null,
  custom: (r.custom as CustomOutfit | null) ?? null,
  occasion: (r.occasion as string | null) ?? null,
  tags: r.tags as string[],
  occasions: r.occasions as string[],
  image: imageUrl("outfits", r) ?? (r.sample as string | null) ?? null,
  archived: !!r.archived_at,
  own: OWN_ID.test(r.id as string),
});
const ATTRIBUTE_COLS = "id, kind, label, words, categories, excludes, archived_at";
const attributeRow = (r: Row): WardrobeAttribute => ({
  id: r.id as string,
  kind: r.kind as AttributeKind,
  label: r.label as string,
  words: r.words as string,
  categories: r.categories as string[],
  excludes: r.excludes as string[],
  archived: !!r.archived_at,
});
const HAIR_COLS = "id, name, group_name, prompt, tags, can_change, sample, image_at, archived_at";
const hairRow = (r: Row): WardrobeHair => ({
  id: r.id as string,
  name: r.name as string,
  group: r.group_name as string,
  prompt: r.prompt as string,
  tags: r.tags as string[],
  canChange: r.can_change as string[],
  image: imageUrl("hair", r) ?? (r.sample as string | null) ?? null,
  archived: !!r.archived_at,
  own: OWN_ID.test(r.id as string),
});

/** What the open workspace may see: the built-in catalog and its own. */
const visible = (param: string) => `(workspace_id IS NULL OR workspace_id = ${param})`;
/** What it may change: its own, and the built-in catalog when an admin of the platform asks. */
const editable = (param: string, admin: boolean) => (admin ? visible(param) : `workspace_id = ${param}`);

/** The whole catalog, archived entries included and marked: old drafts still show and use them. */
export async function readWardrobe() {
  const ws = currentWorkspace();
  const [items, outfits, attributes, hair] = await Promise.all([
    q<Row>(`SELECT ${ITEM_COLS} FROM wardrobe_items WHERE ${visible("$1")} ORDER BY sort, name`, [ws]),
    q<Row>(`SELECT ${OUTFIT_COLS} FROM wardrobe_outfits WHERE ${visible("$1")} ORDER BY kind = 'saved' DESC, kind = 'aesthetic' DESC, sort, name`, [ws]),
    q<Row>(`SELECT ${ATTRIBUTE_COLS} FROM wardrobe_attributes WHERE ${visible("$1")} ORDER BY sort, label`, [ws]),
    q<Row>(`SELECT ${HAIR_COLS} FROM wardrobe_hair WHERE ${visible("$1")} ORDER BY sort, name`, [ws]),
  ]);
  return {
    categories: CATEGORIES,
    items: items.map(itemRow),
    outfits: outfits.map(outfitRow),
    attributes: attributes.map(attributeRow),
    hair: hair.map(hairRow),
    hairGroups: HAIR_GROUPS,
    hairColours: HAIR_COLOURS.map(({ id, label, hex }) => ({ id, label, hex })),
    hairBangs: HAIR_BANGS.map(({ id, label }) => ({ id, label })),
  };
}

// ---- What a photo wears --------------------------------------------------------------------

/** A photo's outfit as picked: a whole outfit by id, or a custom one. Neither means the person described it themselves. */
export interface OutfitPick {
  outfit?: string | null;
  outfitColour?: string | null;
  outfitCustom?: CustomOutfit | null;
  outfitOccasion?: string | null;
}

async function promptCatalog(custom: CustomOutfit | null): Promise<Catalog> {
  const ws = currentWorkspace();
  const [items, attributes] = await Promise.all([
    custom ? q<Row>(`SELECT ${ITEM_COLS} FROM wardrobe_items WHERE id = ANY($1) AND ${visible("$2")}`, [custom.pieces.map((p) => p.id), ws]) : [],
    q<Row>(`SELECT ${ATTRIBUTE_COLS} FROM wardrobe_attributes WHERE ${visible("$1")}`, [ws]),
  ]);
  return { items: new Map(items.map((r) => [r.id as string, itemRow(r)])), attributes: new Map(attributes.map((r) => [r.id as string, attributeRow(r)])) };
}

/**
 * The outfit's and the hairstyle's parts of the image prompt, built here from ids and checked, whatever the browser
 * showed. Null for what isn't picked. Throws when the picks contradict each other, before any money is spent.
 */
export async function lookText(pick: OutfitPick & HairPick, hasCharacter: boolean): Promise<{ outfit: { line: string; keep: string } | null; hair: HairText | null }> {
  let style: WardrobeHair | null = null;
  if (pick.hair) {
    const r = await one<Row>(`SELECT ${HAIR_COLS} FROM wardrobe_hair WHERE id = $1 AND ${visible("$2")}`, [pick.hair, currentWorkspace()]);
    if (!r) throw new WardrobeError(UNKNOWN_HAIR);
    style = hairRow(r);
  }
  return { outfit: await outfitText(pick, style), hair: style && hairText(style, pick, hasCharacter) };
}
const UNKNOWN_HAIR = "That hairstyle isn't in the wardrobe. Pick another one.";

async function outfitText(pick: OutfitPick, hair: WardrobeHair | null): Promise<{ line: string; keep: string } | null> {
  const keep = keepPerson(!!hair);
  let custom = pick.outfitCustom ?? null;
  let prompt: string | null = null;
  if (!custom) {
    if (!pick.outfit) return null;
    const r = await one<Row>(`SELECT ${OUTFIT_COLS} FROM wardrobe_outfits WHERE id = $1 AND ${visible("$2")}`, [pick.outfit, currentWorkspace()]);
    if (!r) throw new WardrobeError("That outfit isn't in the wardrobe. Pick another one.");
    ({ custom, prompt } = outfitRow(r));
  }
  const cat = await promptCatalog(custom);
  if (custom) {
    const problem = outfitProblem(custom, cat);
    if (problem) throw new WardrobeError(problem);
    // A style that comes with a claw clip: the wardrobe's own clip would ask for a second one.
    if (hair?.tags.includes("clip")) {
      custom = { ...custom, pieces: custom.pieces.filter((p) => !(cat.items.get(p.id)?.spot === "hair" && cat.items.get(p.id)?.tags.includes("clip"))) };
      if (!custom.pieces.length) return null;
    }
    return { line: customOutfitLine(custom, pick.outfitOccasion, cat), keep };
  }
  return { line: presetOutfitLine(prompt ?? "", pick.outfitColour, pick.outfitOccasion, cat), keep };
}

/** Refuses ids that aren't in the catalog, so a draft can only store a look that can be shown again. */
export async function assertKnown(pick: OutfitPick & HairPick) {
  const ws = currentWorkspace();
  if (pick.hair && !(await one(`SELECT 1 FROM wardrobe_hair WHERE id = $1 AND ${visible("$2")}`, [pick.hair, ws]))) throw new WardrobeError(UNKNOWN_HAIR);
  if (pick.outfit && !(await one(`SELECT 1 FROM wardrobe_outfits WHERE id = $1 AND ${visible("$2")}`, [pick.outfit, ws]))) throw new WardrobeError("That outfit isn't in the wardrobe. Pick another one.");
  if (pick.outfitOccasion && !(await one(`SELECT 1 FROM wardrobe_attributes WHERE id = $1 AND kind = 'occasion' AND ${visible("$2")}`, [pick.outfitOccasion, ws]))) throw new WardrobeError("That occasion isn't in the wardrobe.");
  if (pick.outfitCustom) {
    const ids = [...new Set(pick.outfitCustom.pieces.map((p) => p.id))];
    const n = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM wardrobe_items WHERE id = ANY($1) AND ${visible("$2")}`, [ids, ws]))?.n ?? 0;
    if (n !== ids.length) throw new WardrobeError("A piece in this outfit isn't in the wardrobe. Remove it and pick another.");
  }
}

const WORN = " The person wears exactly this";
/** A saved outfit's words as they start in a prompt, before its occasion: to recognise it in an older photo. Empty when it can't be written any more. */
export async function savedLine(custom: CustomOutfit) {
  const cat = await promptCatalog(custom);
  return outfitProblem(custom, cat) ? "" : customOutfitLine(custom, null, cat).split(" Details in brackets")[0]!.split(WORN)[0]!;
}

// ---- Saved outfits -------------------------------------------------------------------------

export const Name = z.string().trim().min(1).max(60).regex(/^[^\r\n]*$/, "Keep the name on one line.");
export const SaveOutfit = z.object({ name: Name, custom: CustomOutfit, occasion: z.string().max(80).nullable(), replace: z.boolean().optional() }).strict();

/** Keeps a custom outfit under a name, for every Page. A name already used answers 409 unless `replace` is set. */
export async function saveOutfit(o: z.infer<typeof SaveOutfit>, userId: string) {
  await assertKnown({ outfitCustom: o.custom, outfitOccasion: o.occasion });
  const problem = outfitProblem(o.custom, await promptCatalog(o.custom));
  if (problem) throw new WardrobeError(problem);
  const taken = `You already have a preset called ${o.name}.`;
  const same = await one<{ id: string }>("SELECT id FROM wardrobe_outfits WHERE kind = 'saved' AND archived_at IS NULL AND lower(name) = lower($1) AND workspace_id = $2", [o.name, currentWorkspace()]);
  if (same && !o.replace) throw new WardrobeError(taken, 409);
  try {
    const r = same
      ? await one<Row>(
          `UPDATE wardrobe_outfits SET name = $2, custom = $3, occasion = $4, image = NULL, image_at = NULL, updated_at = now() WHERE id = $1 RETURNING ${OUTFIT_COLS}`,
          [same.id, o.name, o.custom, o.occasion],
        )
      : await one<Row>(
          `INSERT INTO wardrobe_outfits (id, kind, name, group_name, custom, occasion, occasions, sort, created_by, workspace_id)
           VALUES ($1, 'saved', $2, 'Saved', $3, $4, $5, (SELECT coalesce(max(sort), 0) + 10 FROM wardrobe_outfits), $6, $7) RETURNING ${OUTFIT_COLS}`,
          [`saved-${randomUUID()}`, o.name, o.custom, o.occasion, o.occasion ? [o.occasion] : [], userId, currentWorkspace()],
        );
    return outfitRow(r!);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new WardrobeError(taken, 409);
    throw e;
  }
}

// ---- Editing the catalog -------------------------------------------------------------------

export const Words = z.string().trim().min(3).max(400).regex(/^[^\r\n]*$/, "Keep the wording on one line.");
const Tags = z
  .array(z.string().trim().toLowerCase().min(1).max(40).regex(/^[^\r\n,]*$/))
  .max(30)
  .transform((t) => [...new Set(t)]);
const Ids = z
  .array(z.string().min(1).max(80))
  .max(60)
  .transform((t) => [...new Set(t)]);
const CATEGORY_IDS = CATEGORIES.map((c) => c.id) as [string, ...string[]];

export const ItemFields = z
  .object({ name: Name, category: z.enum(CATEGORY_IDS), prompt: Words, tags: Tags, aesthetics: Ids, occasions: Ids, materials: Ids, canChange: z.array(z.enum(CHANGES)).max(4), spot: z.enum(SPOTS).nullable() })
  .strict();
export const OutfitFields = z.object({ name: Name, group: Name, prompt: Words, tags: Tags, occasions: Ids }).strict();
export const AttributeFields = z
  .object({ kind: z.enum(["fit", "material", "pattern", "occasion"]), label: Name, words: z.string().trim().min(1).max(120).regex(/^[^\r\n]*$/), categories: z.array(z.enum(CATEGORY_IDS)), excludes: Tags })
  .strict();
export const HairFields = z.object({ name: Name, group: z.enum(HAIR_GROUPS), prompt: Words, tags: Tags, canChange: z.array(z.enum(HAIR_CHANGES)).max(2) }).strict();
const archived = { archived: z.boolean() };
export const ItemPatch = ItemFields.extend(archived).partial();
export const HairPatch = HairFields.extend(archived).partial();
export const OutfitPatch = OutfitFields.extend(archived).partial();
/** An attribute's kind is fixed: drafts store its id under that kind. */
export const AttributePatch = AttributeFields.omit({ kind: true }).extend(archived).partial();

const TABLES = { items: "wardrobe_items", outfits: "wardrobe_outfits", attributes: "wardrobe_attributes", hair: "wardrobe_hair" } as const;
type Table = keyof typeof TABLES;

/** An id from the name that isn't taken. Ids never change afterwards, even when the name does. */
async function newId(table: Table, name: string) {
  const base = slug(name).slice(0, 60) || (table === "hair" ? table : table.slice(0, -1));
  const taken = new Set((await q<{ id: string }>(`SELECT id FROM ${TABLES[table]} WHERE id = $1 OR id LIKE $1 || '-%'`, [base])).map((r) => r.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

async function checkRefs(f: { aesthetics?: string[]; occasions?: string[]; materials?: string[] }) {
  const has = async (ids: string[] | undefined, sql: string, what: string) => {
    if (!ids?.length) return;
    const n = (await one<{ n: number }>(`${sql} AND ${visible("$2")}`, [ids, currentWorkspace()]))?.n ?? 0;
    if (n !== ids.length) throw new WardrobeError(`One of the ${what} isn't in the wardrobe.`);
  };
  await has(f.aesthetics, "SELECT count(*)::int AS n FROM wardrobe_outfits WHERE kind = 'aesthetic' AND id = ANY($1)", "aesthetics");
  await has(f.occasions, "SELECT count(*)::int AS n FROM wardrobe_attributes WHERE kind = 'occasion' AND id = ANY($1)", "occasions");
  await has(f.materials, "SELECT count(*)::int AS n FROM wardrobe_attributes WHERE kind = 'material' AND id = ANY($1)", "materials");
}

const COLUMN: Record<string, string> = { canChange: "can_change", group: "group_name" };
async function update(table: Table, id: string, patch: Record<string, unknown>, cols: string, admin: boolean): Promise<Row> {
  const { archived: archive, ...fields } = patch;
  const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
  const sets = keys.map((k, i) => `${COLUMN[k] ?? k} = $${i + 2}`);
  if (archive !== undefined) sets.push(`archived_at = ${archive ? "coalesce(archived_at, now())" : "NULL"}`);
  if (table !== "attributes") sets.push("updated_at = now()");
  if (!sets.length) throw new WardrobeError("Nothing to change.");
  try {
    const r = await one<Row>(`UPDATE ${TABLES[table]} SET ${sets.join(", ")} WHERE id = $1 AND ${editable(`$${keys.length + 2}`, admin)} RETURNING ${cols}`, [
      id,
      ...keys.map((k) => fields[k]),
      currentWorkspace(),
    ]);
    if (!r) throw new WardrobeError("That isn't in the wardrobe any more.", 404);
    return r;
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new WardrobeError("Another saved outfit has that name.", 409);
    throw e;
  }
}
const nextSort = (table: Table) => `(SELECT coalesce(max(sort), 0) + 10 FROM ${TABLES[table]})`;

/** An accessory says where it is worn; nothing else does. */
function withSpot<T extends { category: string; spot: string | null }>(f: T): T {
  if (f.category !== "accessories") return { ...f, spot: null };
  if (!f.spot) throw new WardrobeError("Say where this accessory is worn.");
  return f;
}

export async function createItem(input: z.infer<typeof ItemFields>) {
  const f = withSpot(input);
  await checkRefs(f);
  const r = await one<Row>(
    `INSERT INTO wardrobe_items (id, name, category, prompt, tags, aesthetics, occasions, materials, can_change, spot, sort)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,${nextSort("items")}) RETURNING ${ITEM_COLS}`,
    [await newId("items", f.name), f.name, f.category, f.prompt, f.tags, f.aesthetics, f.occasions, f.materials, f.canChange, f.spot],
  );
  return itemRow(r!);
}
export async function updateItem(id: string, patch: z.infer<typeof ItemPatch>, admin: boolean) {
  await checkRefs(patch);
  if (patch.category !== undefined || patch.spot !== undefined) {
    const now = await one<{ category: string; spot: string | null }>("SELECT category, spot FROM wardrobe_items WHERE id = $1", [id]);
    if (!now) throw new WardrobeError("That isn't in the wardrobe any more.", 404);
    const { category, spot } = withSpot({ category: patch.category ?? now.category, spot: patch.spot !== undefined ? patch.spot : now.spot });
    patch = { ...patch, category, spot: spot as z.infer<typeof ItemFields>["spot"] };
  }
  return itemRow(await update("items", id, patch, ITEM_COLS, admin));
}

/** An outfit or hairstyle read from the workspace's own photo, picture included. Colour (and bangs) stay the person's to change. */
export async function addOwnWardrobe(kind: "outfit" | "hair", f: { id: string; name: string; prompt: string; image: Buffer }, userId: string) {
  const values = [f.id, f.name, OWN_GROUP, f.prompt, f.image, currentWorkspace()];
  if (kind === "outfit")
    return outfitRow(
      (await one<Row>(
        `INSERT INTO wardrobe_outfits (id, kind, name, group_name, prompt, image, image_at, sort, workspace_id, created_by)
         VALUES ($1,'outfit',$2,$3,$4,$5,now(),${nextSort("outfits")},$6,$7) RETURNING ${OUTFIT_COLS}`,
        [...values, userId],
      ))!,
    );
  return hairRow(
    (await one<Row>(
      `INSERT INTO wardrobe_hair (id, name, group_name, prompt, can_change, image, image_at, sort, workspace_id)
       VALUES ($1,$2,$3,$4,'{colour,bangs}',$5,now(),${nextSort("hair")},$6) RETURNING ${HAIR_COLS}`,
      values,
    ))!,
  );
}

export async function createOutfit(f: z.infer<typeof OutfitFields>) {
  if (f.group === OWN_GROUP) throw new WardrobeError(NOT_OWN);
  await checkRefs(f);
  const r = await one<Row>(
    `INSERT INTO wardrobe_outfits (id, kind, name, group_name, prompt, tags, occasions, sort)
     VALUES ($1,$2,$3,$4,$5,$6,$7,${nextSort("outfits")}) RETURNING ${OUTFIT_COLS}`,
    [await newId("outfits", f.name), f.group === "Aesthetics" ? "aesthetic" : "outfit", f.name, f.group, f.prompt, f.tags, f.occasions],
  );
  return outfitRow(r!);
}
export async function updateOutfit(id: string, patch: z.infer<typeof OutfitPatch>, admin: boolean) {
  await checkRefs(patch);
  const now = await one<{ kind: string; group_name: string }>(`SELECT kind, group_name FROM wardrobe_outfits WHERE id = $1 AND ${editable("$2", admin)}`, [id, currentWorkspace()]);
  if (!now) throw new WardrobeError("That isn't in the wardrobe any more.", 404);
  if (now.kind === "saved" && (patch.prompt !== undefined || patch.group !== undefined)) throw new WardrobeError("A saved outfit is made of pieces. Change it in Photo setup and save it again.");
  if (patch.group !== undefined && (patch.group === OWN_GROUP) !== (now.group_name === OWN_GROUP)) throw new WardrobeError(NOT_OWN);
  // Pieces are tagged with aesthetics by id, so an aesthetic stays one.
  if (patch.group !== undefined && now.kind !== "saved" && (patch.group === "Aesthetics") !== (now.kind === "aesthetic")) throw new WardrobeError("An aesthetic stays under Aesthetics, and other outfits stay out of it.");
  return outfitRow(await update("outfits", id, patch, OUTFIT_COLS, admin));
}

export async function createAttribute(f: z.infer<typeof AttributeFields>) {
  const r = await one<Row>(
    `INSERT INTO wardrobe_attributes (id, kind, label, words, categories, excludes, sort) VALUES ($1,$2,$3,$4,$5,$6,${nextSort("attributes")}) RETURNING ${ATTRIBUTE_COLS}`,
    [await newId("attributes", f.label), f.kind, f.label, f.words, f.categories, f.excludes],
  );
  return attributeRow(r!);
}
export const updateAttribute = async (id: string, patch: z.infer<typeof AttributePatch>, admin: boolean) => attributeRow(await update("attributes", id, patch, ATTRIBUTE_COLS, admin));

export async function createHair(f: z.infer<typeof HairFields>) {
  const r = await one<Row>(
    `INSERT INTO wardrobe_hair (id, name, group_name, prompt, tags, can_change, sort) VALUES ($1,$2,$3,$4,$5,$6,${nextSort("hair")}) RETURNING ${HAIR_COLS}`,
    [await newId("hair", f.name), f.name, f.group, f.prompt, f.tags, f.canChange],
  );
  return hairRow(r!);
}
export async function updateHair(id: string, patch: z.infer<typeof HairPatch>, admin: boolean) {
  if (patch.group !== undefined && OWN_ID.test(id)) throw new WardrobeError(NOT_OWN);
  return hairRow(await update("hair", id, patch, HAIR_COLS, admin));
}

// ---- Thumbnails ----------------------------------------------------------------------------

export type Pictured = "items" | "outfits" | "hair";
const COLS: Record<Pictured, string> = { items: ITEM_COLS, outfits: OUTFIT_COLS, hair: HAIR_COLS };
const entryOf = (type: Pictured, r: Row) => (type === "items" ? itemRow(r) : type === "outfits" ? outfitRow(r) : hairRow(r));
const pictured = async (type: Pictured, id: string, admin: boolean) => {
  const r = await one<Row>(`SELECT ${COLS[type]} FROM ${TABLES[type]} WHERE id = $1 AND ${editable("$2", admin)}`, [id, currentWorkspace()]);
  if (!r) throw new WardrobeError("That isn't in the wardrobe any more.", 404);
  return r;
};
export const wardrobeImage = async (type: Pictured, id: string) => (await one<{ image: Buffer | null }>(`SELECT image FROM ${TABLES[type]} WHERE id = $1 AND ${visible("$2")}`, [id, currentWorkspace()]))?.image ?? null;

export async function setWardrobeImage(type: Pictured, id: string, image: Buffer, admin: boolean) {
  if (!imageMime(image)) throw new WardrobeError("That isn't a JPEG, PNG or WebP image.");
  const r = await one<Row>(`UPDATE ${TABLES[type]} SET image = $2, image_at = now(), updated_at = now() WHERE id = $1 AND ${editable("$3", admin)} RETURNING ${COLS[type]}`, [id, image, currentWorkspace()]);
  if (!r) throw new WardrobeError("That isn't in the wardrobe any more.", 404);
  return entryOf(type, r);
}

/** One product photo, clothes only, or a studio portrait of a made-up person for a hairstyle. Paid: goes through the same budget check and spend record as every other image. */
export async function generateWardrobeImage(type: Pictured, id: string, modelId: string, admin: boolean, stop?: AbortSignal) {
  const r = await pictured(type, id, admin);
  let clothes = (r.prompt as string | null) ?? "";
  if (r.custom) clothes = customOutfitLine(r.custom as CustomOutfit, null, await promptCatalog(r.custom as CustomOutfit)).replace(/ The person wears exactly this.*$/, "");
  const model = await resolveImageModel(modelId);
  const portrait = [
    "Studio portrait of a fictional adult woman in her mid-twenties (not a real person), to show a hairstyle.",
    `Hair: ${clothes.trim()}`,
    "Head to upper chest, head centred, with empty space above the head and at both sides so no hair is cut off. Turned slightly so the style is easy to see, face visible, soft smile.",
    "Plain white crew-neck top, plain light-grey background, soft even light. Photorealistic. No text, no logos, no watermark.",
  ];
  const product = [
    `Product photo for a clothing catalog: ${clothes.trim()}`,
    `${type === "items" ? "Only this one item" : "The whole outfit"}, laid flat and neatly arranged, seen from directly above, centred with even space around it.`,
    "Plain light warm-grey background, soft even light, true colours, sharp fabric detail.",
    "No person, no mannequin, no body, no hanger, no text, no logos, no watermark.",
  ];
  const prompt = (type === "hair" ? portrait : product).join("\n");
  let drawn;
  try {
    drawn = await drawWith({ gateway: model.saved.gateway, api: model.saved.api, ...model.price }, prompt, "4:5", model.label, stop);
  } catch (e) {
    if (stop?.aborted) throw new WardrobeError("Stopped · the model may still bill this image", 499);
    if (e instanceof ImageModelError) throw new WardrobeError(e.message, e.status);
    throw e;
  }
  await recordSpend({ feature: "photo", what: `Wardrobe thumbnail: ${r.name as string}`, model: modelId, pageId: null, tokensIn: drawn.tokensIn, tokensOut: drawn.tokensOut, costUsd: drawn.costUsd });
  if (stop?.aborted) throw new WardrobeError("Stopped · the model may still bill this image", 499);
  return { entry: await setWardrobeImage(type, id, drawn.image, admin), costUsd: drawn.costUsd };
}
