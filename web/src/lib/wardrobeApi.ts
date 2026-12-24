import { request } from "../api";

/** The wardrobe catalog. Super admin only. Matches server/src/studio/wardrobe.ts. */
export type AttributeKind = "fit" | "material" | "pattern" | "occasion";
export type ChangeKind = "colour" | "fit" | "material" | "pattern";

export interface WardrobeItem {
  id: string;
  name: string;
  category: string;
  /** Its exact wording in the prompt. */
  prompt: string;
  tags: string[];
  aesthetics: string[];
  occasions: string[];
  materials: string[];
  canChange: ChangeKind[];
  /** Accessories: where it's worn. */
  spot: string | null;
  image: string | null;
  archived: boolean;
}
export interface OutfitPiece {
  id: string;
  colour?: string | null;
  fit?: string | null;
  material?: string | null;
  pattern?: string | null;
}
export interface CustomOutfit {
  /** In the order they were picked. */
  pieces: OutfitPiece[];
  layered: boolean;
}
export interface WardrobeOutfit {
  id: string;
  kind: "aesthetic" | "outfit" | "saved";
  name: string;
  group: string;
  prompt: string | null;
  custom: CustomOutfit | null;
  occasion: string | null;
  tags: string[];
  occasions: string[];
  image: string | null;
  archived: boolean;
  /** Made from your own photo in Photo setup. */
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
  /** Its exact wording in the prompt. */
  prompt: string;
  /** "high" (a hat would cover it) and "clip" (it already has a claw clip) also carry rules. */
  tags: string[];
  canChange: ("colour" | "bangs")[];
  image: string | null;
  archived: boolean;
  /** Made from your own photo in Photo setup. */
  own: boolean;
}
export interface Wardrobe {
  categories: { id: string; label: string }[];
  items: WardrobeItem[];
  outfits: WardrobeOutfit[];
  attributes: WardrobeAttribute[];
  hair: WardrobeHair[];
  hairGroups: string[];
  hairColours: { id: string; label: string; hex: string }[];
  hairBangs: { id: string; label: string }[];
}

/** What a photo wears: a whole outfit by id, or a custom one. */
export interface OutfitPick {
  outfit: string | null;
  outfitColour: string | null;
  outfitCustom: CustomOutfit | null;
  outfitOccasion: string | null;
}

/** A photo's hairstyle; without one the person keeps their own hair. */
export interface HairPick {
  hair: string | null;
  hairColour: string | null;
  hairBangs: string | null;
}
/** What to write the prompt text for. `character`: someone is picked, so a hairstyle has to replace their own hair. */
export type LookRequest = Partial<OutfitPick & HairPick> & { character?: boolean };
export interface LookPreview {
  text: { line: string; keep: string } | null;
  hair: { line: string; keep: string | null } | null;
}

export type ItemFields = Omit<WardrobeItem, "id" | "image" | "archived">;
export type OutfitFields = Pick<WardrobeOutfit, "name" | "group" | "tags" | "occasions"> & { prompt: string };
export type HairFields = Omit<WardrobeHair, "id" | "image" | "archived" | "own">;
export type AttributeFields = Omit<WardrobeAttribute, "id" | "archived">;
type Patch<T> = Partial<T & { archived: boolean }>;
export type Pictured = "items" | "outfits" | "hair";
export type PicturedEntry = WardrobeItem | WardrobeOutfit | WardrobeHair;

const base = "/api/wardrobe";
const at = (type: string, id: string) => `${base}/${type}/${encodeURIComponent(id)}`;

export const wardrobeApi = {
  read: () => request<Wardrobe>("GET", base),
  /** The exact text the server would put in the image prompt. */
  preview: (pick: LookRequest, signal?: AbortSignal) => request<LookPreview>("POST", `${base}/preview`, pick, signal),
  /** 409 when the name is taken; send `replace` to overwrite it. */
  save: (body: { name: string; custom: CustomOutfit; occasion: string | null; replace?: boolean }) => request<{ outfit: WardrobeOutfit }>("POST", `${base}/saved`, body),
  createItem: (f: ItemFields) => request<{ item: WardrobeItem }>("POST", `${base}/items`, f),
  updateItem: (id: string, f: Patch<ItemFields>) => request<{ item: WardrobeItem }>("PATCH", at("items", id), f),
  createOutfit: (f: OutfitFields) => request<{ outfit: WardrobeOutfit }>("POST", `${base}/outfits`, f),
  updateOutfit: (id: string, f: Patch<OutfitFields>) => request<{ outfit: WardrobeOutfit }>("PATCH", at("outfits", id), f),
  createHair: (f: HairFields) => request<{ hair: WardrobeHair }>("POST", `${base}/hair`, f),
  updateHair: (id: string, f: Patch<HairFields>) => request<{ hair: WardrobeHair }>("PATCH", at("hair", id), f),
  createAttribute: (f: AttributeFields) => request<{ attribute: WardrobeAttribute }>("POST", `${base}/attributes`, f),
  updateAttribute: (id: string, f: Patch<Omit<AttributeFields, "kind">>) => request<{ attribute: WardrobeAttribute }>("PATCH", at("attributes", id), f),
  setImage: (type: Pictured, id: string, jpeg: string) => request<{ entry: PicturedEntry }>("PUT", `${at(type, id)}/image`, { jpeg }),
  /** Paid. The full-size picture is kept first; the caller then stores a small copy with setImage. */
  generateImage: (type: Pictured, id: string, model: string | undefined, signal?: AbortSignal) =>
    request<{ entry: PicturedEntry; costUsd: number | null }>("POST", `${at(type, id)}/generate-image`, { model }, signal),
};
