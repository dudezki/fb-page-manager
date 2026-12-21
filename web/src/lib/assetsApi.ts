import { request, type Character, type PhotoPost } from "../api";

/** The Page's image library (Assets). Super admin only. */
export type AssetFilter = "all" | "post" | "character" | "upload" | "used";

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
}

export interface AssetList {
  assets: Asset[];
  more: boolean;
  counts: Record<AssetFilter, number>;
  bytes: number;
  thisMonth: { images: number; costUsd: number };
}

const enc = encodeURIComponent;
const base = (pageId: string) => `/api/pages/${enc(pageId)}/assets`;

export const assetsApi = {
  list: (pageId: string, o: { filter: AssetFilter; q?: string; before?: string }, signal?: AbortSignal) => {
    const p = new URLSearchParams({ filter: o.filter });
    if (o.q) p.set("q", o.q);
    if (o.before) p.set("before", o.before);
    return request<AssetList>("GET", `${base(pageId)}?${p}`, undefined, signal);
  },
  upload: (pageId: string, jpeg: string) => request<{ id: string }>("POST", base(pageId), { jpeg }),
  remove: (pageId: string, id: string) => request<{ ok: true }>("DELETE", `${base(pageId)}/${enc(id)}`),
  newPost: (pageId: string, id: string) => request<{ post: PhotoPost }>("POST", `${base(pageId)}/${enc(id)}/new-post`, {}),
  addToSet: (pageId: string, id: string, characterId: string) =>
    request<{ character: Character }>("POST", `${base(pageId)}/${enc(id)}/character-set`, { characterId }),
};
