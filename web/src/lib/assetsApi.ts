import type { CustomOutfit } from "./wardrobeApi";
import { request, type AiImage, type Artwork, type Character, type PhotoPost, type PhotoStyle } from "../api";

/** The Page's image library (Assets). Super admin only. */
export type AssetFilter = "all" | "post" | "generated" | "character" | "upload" | "used";

export interface Asset {
  id: string;
  purpose: "character" | "post";
  source: "ai" | "upload";
  prompt: string;
  model: string | null;
  aspect: string | null;
  refsUsed: number;
  costUsd: number | null;
  bytes: number;
  createdAt: string;
  characterId: string | null;
  characterName: string | null;
  inSet: boolean;
  usedIn: { postId: string; caption: string; postedAt: string; permalink: string | null } | null;
  draftId: string | null;
  /** The scheduled post this image belongs to, if any. */
  scheduledId: string | null;
  generated: boolean;
}

export interface AssetList {
  assets: Asset[];
  more: boolean;
  counts: Record<AssetFilter, number>;
  bytes: number;
  thisMonth: { images: number; costUsd: number };
}

/** What a photo was made with. `lost`: what it had that can't come back. */
export type LostPart = "character" | "model" | "shot" | "mood" | "outfit" | "hair" | "place" | "clothes" | "background";
export interface ReusedSetup {
  setup: Omit<GenerateBody, "model" | "aspect"> & { model: string | null; aspect: NonNullable<Artwork["aspect"]> | null };
  lost: LostPart[];
}
/** A photo to start Generate asset from. */
export interface ReuseStart extends ReusedSetup {
  original: Asset;
}

const enc = encodeURIComponent;
const base = (pageId: string) => `/api/pages/${enc(pageId)}/assets`;

export interface GenerateBody {
  characterId: string | null;
  prompt: string;
  style: PhotoStyle;
  shot: string | null;
  mood: string | null;
  outfit: string | null;
  outfitColour: string | null;
  outfitCustom: CustomOutfit | null;
  outfitOccasion: string | null;
  hair: string | null;
  hairColour: string | null;
  hairBangs: string | null;
  place: string | null;
  environment: string | null;
  model?: string;
  aspect: NonNullable<Artwork["aspect"]>;
  clothesId: string | null;
  backgroundId: string | null;
}

export const assetsApi = {
  list: (pageId: string, o: { filter: AssetFilter; q?: string; before?: string }, signal?: AbortSignal) => {
    const p = new URLSearchParams({ filter: o.filter });
    if (o.q) p.set("q", o.q);
    if (o.before) p.set("before", o.before);
    return request<AssetList>("GET", `${base(pageId)}?${p}`, undefined, signal);
  },
  upload: (pageId: string, jpeg: string) => request<{ id: string }>("POST", base(pageId), { jpeg }),
  /** Generate asset: New Post's generator, saved straight to the library. */
  generate: (pageId: string, body: GenerateBody, signal?: AbortSignal) => request<{ image: AiImage }>("POST", `${base(pageId)}/generate`, body, signal),
  setup: (pageId: string, id: string) => request<ReusedSetup>("GET", `${base(pageId)}/${enc(id)}/setup`),
  addReference: (pageId: string, jpeg: string) => request<{ id: string }>("POST", `${base(pageId)}/references`, { jpeg }),
  dropReference: (pageId: string, id: string) => request<{ ok: true }>("DELETE", `${base(pageId)}/references/${enc(id)}`),
  remove: (pageId: string, id: string) => request<{ ok: true }>("DELETE", `${base(pageId)}/${enc(id)}`),
  newPost: (pageId: string, id: string) => request<{ post: PhotoPost }>("POST", `${base(pageId)}/${enc(id)}/new-post`, {}),
  /** Several images, in order, as one post. */
  newPostFrom: (pageId: string, assetIds: string[]) => request<{ post: PhotoPost }>("POST", `${base(pageId)}/new-post`, { assetIds }),
  addToSet: (pageId: string, id: string, characterId: string) =>
    request<{ character: Character }>("POST", `${base(pageId)}/${enc(id)}/character-set`, { characterId }),
};
