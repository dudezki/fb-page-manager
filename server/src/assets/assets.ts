import { randomUUID } from "node:crypto";
import { one, q } from "../db.js";
import { createDraft, getPhotoPost, MAX_PHOTOS, type PhotoPost } from "../studio/photoPosts.js";
import { type PhotoSetup, reuseSetup } from "../studio/setup.js";
import { getCharacter, getImage, LIMITS, sceneOf, StudioError, uploadImage } from "../studio/studio.js";

/**
 * Assets: every stored image of a Page in one library (post photos, character images, uploads).
 * Images live in ai_images; this module only lists and re-uses them. Super admin only, like the studio.
 */
export const ASSET_FILTERS = ["all", "post", "generated", "character", "upload", "used"] as const;
export type AssetFilter = (typeof ASSET_FILTERS)[number];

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
  /** The photo post on Facebook that used this image, if any. Such images can't be deleted here. */
  usedIn: { postId: string; caption: string; postedAt: string; permalink: string | null } | null;
  /** The draft this image belongs to, if any. */
  draftId: string | null;
  /** The scheduled post this image belongs to, if any. */
  scheduledId: string | null;
  /** Made in Assets with Generate asset, not for a post. */
  generated: boolean;
}

const PAGE_SIZE = 60;

/** Matches the filter: kept in one place so the list and the counts agree. */
const WHERE: Record<AssetFilter, string> = {
  all: "TRUE",
  post: "i.purpose = 'post' AND i.source = 'ai' AND i.post_id IS NOT NULL",
  // Made in Assets with Generate asset: not tied to a post until one uses a copy.
  generated: "i.purpose = 'post' AND i.source = 'ai' AND i.post_id IS NULL",
  character: "i.purpose = 'character'",
  upload: "i.source = 'upload'",
  used: "u.id IS NOT NULL",
};

/** The image and the copies posts made of it, as one list of ids. */
const SELF_AND_COPIES = "ARRAY(SELECT i.id UNION ALL SELECT k.id FROM ai_images k WHERE k.copied_from = i.id)";

// A post's copy of a library image is not listed while the original is there: the original shows where it was used.
const FROM = `
  FROM ai_images i
  LEFT JOIN characters c ON c.id = i.character_id
  LEFT JOIN LATERAL (
    SELECT p.id, p.caption, p.posted_at, p.permalink FROM photo_posts p
    WHERE p.image_ids && ${SELF_AND_COPIES} AND p.status = 'posted' ORDER BY p.posted_at DESC LIMIT 1
  ) u ON TRUE
  LEFT JOIN LATERAL (
    SELECT p.id, p.status FROM photo_posts p
    WHERE (p.id = i.post_id OR p.id IN (SELECT k.post_id FROM ai_images k WHERE k.copied_from = i.id AND k.image IS NOT NULL)) AND p.status IN ('draft','scheduled') ORDER BY p.status = 'draft', p.updated_at DESC LIMIT 1
  ) d ON TRUE
  WHERE i.page_id = $1 AND i.image IS NOT NULL AND i.purpose <> 'reference' -- clothes/background photos belong to their post
    AND NOT EXISTS (SELECT 1 FROM ai_images o WHERE o.id = i.copied_from AND o.image IS NOT NULL)`;

const toAsset = (r: Record<string, unknown>): Asset => ({
  id: r.id as string,
  purpose: r.purpose as Asset["purpose"],
  source: r.source as Asset["source"],
  prompt: r.prompt as string,
  model: (r.model as string | null) ?? null,
  aspect: (r.aspect as string | null) ?? null,
  refsUsed: Number(r.refs_used ?? 0),
  costUsd: r.cost_usd == null ? null : Number(r.cost_usd),
  bytes: Number(r.bytes ?? 0),
  createdAt: (r.created_at as Date).toISOString(),
  characterId: (r.character_id as string | null) ?? null,
  characterName: (r.character_name as string | null) ?? null,
  inSet: Boolean(r.in_set),
  usedIn: r.used_id
    ? { postId: r.used_id as string, caption: (r.used_caption as string) ?? "", postedAt: (r.used_at as Date).toISOString(), permalink: (r.used_permalink as string | null) ?? null }
    : null,
  draftId: r.draft_status === "draft" ? (r.draft_id as string) : null,
  scheduledId: r.draft_status === "scheduled" ? (r.draft_id as string) : null,
  generated: r.purpose === "post" && r.source === "ai" && r.post_id == null,
});

/** One page of the library, newest first, plus counts per filter and the total size. */
export async function listAssets(pageId: string, o: { filter: AssetFilter; search?: string; before?: string }) {
  const params: unknown[] = [pageId];
  let where = WHERE[o.filter];
  if (o.search) {
    params.push(`%${o.search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    where += ` AND (i.prompt ILIKE $${params.length} OR c.name ILIKE $${params.length})`;
  }
  if (o.before) {
    params.push(o.before);
    where += ` AND i.created_at < $${params.length}`;
  }
  const rows = await q<Record<string, unknown>>(
    `SELECT i.id, i.purpose, i.source, i.prompt, i.model, i.aspect, i.refs_used, i.cost_usd, octet_length(i.image) AS bytes,
            i.created_at, i.character_id, c.name AS character_name, i.in_set,
            u.id AS used_id, u.caption AS used_caption, u.posted_at AS used_at, u.permalink AS used_permalink, d.id AS draft_id, d.status AS draft_status, i.post_id
     ${FROM} AND ${where}
     ORDER BY i.created_at DESC LIMIT ${PAGE_SIZE + 1}`,
    params,
  );
  const counts = await one<Record<AssetFilter, number> & { bytes: number; month_count: number; month_cost: number | null }>(
    `SELECT count(*)::int AS all,
            count(*) FILTER (WHERE ${WHERE.post})::int AS post,
            count(*) FILTER (WHERE ${WHERE.generated})::int AS generated,
            count(*) FILTER (WHERE ${WHERE.character})::int AS character,
            count(*) FILTER (WHERE ${WHERE.upload})::int AS upload,
            count(*) FILTER (WHERE ${WHERE.used})::int AS used,
            (SELECT COALESCE(sum(octet_length(image)), 0) FROM ai_images WHERE page_id = $1 AND purpose <> 'reference')::float8 AS bytes,
            count(*) FILTER (WHERE i.source = 'ai' AND i.created_at >= date_trunc('month', now()))::int AS month_count,
            sum(i.cost_usd) FILTER (WHERE i.created_at >= date_trunc('month', now()))::float8 AS month_cost
     ${FROM}`,
    [pageId],
  );
  return {
    assets: rows.slice(0, PAGE_SIZE).map(toAsset),
    more: rows.length > PAGE_SIZE,
    counts: { all: counts!.all, post: counts!.post, generated: counts!.generated, character: counts!.character, upload: counts!.upload, used: counts!.used },
    bytes: Number(counts!.bytes),
    thisMonth: { images: counts!.month_count, costUsd: counts!.month_cost ?? 0 },
  };
}

async function assetImage(id: string, pageId: string) {
  const img = await getImage(id);
  if (!img || img.pageId !== pageId) throw new StudioError("Image not found.", 404);
  return img;
}

const usedInPost = async (id: string) => (await one<{ status: string }>(
    `SELECT p.status FROM ai_images i JOIN photo_posts p ON p.image_ids && ${SELF_AND_COPIES} AND p.status <> 'draft' WHERE i.id = $1 ORDER BY p.status = 'posted' DESC LIMIT 1`,
    [id],
  ))?.status;

/** Drops the bytes (the row stays so model ratings still count). Images a post on Facebook used, or used a copy of, are kept. */
export async function deleteAsset(id: string, pageId: string) {
  await assetImage(id, pageId);
  const used = await usedInPost(id);
  if (used) throw new StudioError(`This image is in a ${used === "scheduled" ? "scheduled post" : "post on Facebook"}, so it stays in the library.`, 409);
  await q("UPDATE ai_images SET image = NULL, in_set = false WHERE id = $1", [id]);
}

// ---- Generate asset: clothes and background photos that belong to no post ----------------

/** Stores a clothes or background photo for Generate asset. It is not listed in Assets, and goes after a day unless a photo was made with it. */
export async function addLooseReference(pageId: string, userId: string, jpeg: Buffer) {
  return (await uploadImage({ pageId, userId, purpose: "reference", characterId: null, jpeg })).id;
}

/** The id when it is a clothes or background photo of this Page that still has its bytes: one just added, or one an earlier photo was made with. */
export async function looseReference(id: string | null | undefined, pageId: string) {
  if (!id) return null;
  const r = await one("SELECT 1 FROM ai_images WHERE id = $1 AND page_id = $2 AND purpose = 'reference' AND image IS NOT NULL", [id, pageId]);
  if (!r) throw new StudioError("That clothes or background photo is gone. Add it again.", 404);
  return id;
}

/** Nothing needs reference photo `r` any more: no photo still here was made with it, and no post has it attached. */
const UNUSED = `NOT EXISTS (SELECT 1 FROM ai_images m WHERE r.id = ANY(m.ref_ids) AND m.image IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM photo_posts p WHERE r.id IN (p.clothes_id, p.background_id))`;

export async function dropLooseReference(id: string, pageId: string) {
  await q(`UPDATE ai_images r SET image = NULL WHERE r.id = $1 AND r.page_id = $2 AND r.purpose = 'reference' AND r.post_id IS NULL AND ${UNUSED}`, [id, pageId]);
}

/** Clean-up: a clothes or background photo is kept for as long as a photo made with it, so its setup can be used again. */
export async function dropOldLooseReferences() {
  const r = await q(`UPDATE ai_images r SET image = NULL WHERE r.purpose = 'reference' AND r.image IS NOT NULL AND r.created_at < now() - interval '1 day' AND ${UNUSED} RETURNING r.id`);
  return r.length;
}

/** What a photo was made with. Uploads and character images have no setup. */
export async function assetSetup(id: string, pageId: string) {
  const img = await assetImage(id, pageId);
  if (img.purpose !== "post" || img.source !== "ai") throw new StudioError("Only photos made here have a setup to use again.", 409);
  const r = await one<{ setup: PhotoSetup | null }>("SELECT setup FROM ai_images WHERE id = $1", [id]);
  return reuseSetup(img, r?.setup ?? null);
}

/** Copies the image row (bytes included) with new ownership; the original keeps its place, and a post's copy points back to it. */
async function copyImage(id: string, o: { purpose: "post" | "character"; characterId: string | null; postId: string | null; inSet: boolean; userId: string }) {
  const newId = randomUUID();
  const r = await one<{ id: string }>(
    `INSERT INTO ai_images (id, page_id, character_id, purpose, source, image, prompt, model, aspect, refs_used, tokens_in, tokens_out, cost_usd, in_set, created_by, post_id, copied_from, ref_ids, setup)
     SELECT $2, page_id, $3, $4, source, image, prompt, model, aspect, refs_used, NULL, NULL, NULL, $5, $6, $7::uuid, CASE WHEN $7::uuid IS NOT NULL THEN id END, ref_ids, setup
     FROM ai_images WHERE id = $1 AND image IS NOT NULL RETURNING id`,
    [id, newId, o.characterId, o.purpose, o.inSet, o.userId, o.postId],
  );
  if (!r) throw new StudioError("Image not found.", 404);
  return newId;
}

/**
 * Starts a new photo-post draft with these images chosen, in this order. The draft gets its own copies, so deleting or
 * clearing the draft never touches the library originals. Cost is not copied: it was paid once, by the original.
 */
export async function useInNewPost(ids: string[], pageId: string, userId: string) {
  if (!ids.length || ids.length > MAX_PHOTOS) throw new StudioError(`Pick 1 to ${MAX_PHOTOS} images.`);
  const imgs = [];
  for (const id of ids) imgs.push(await assetImage(id, pageId));
  const draft = await createDraft(pageId, userId);
  const copies = [];
  for (const id of ids) copies.push(await copyImage(id, { purpose: "post", characterId: null, postId: draft.id, inSet: false, userId }));
  const first = imgs[0]!;
  await q("UPDATE photo_posts SET image_id = $2, image_ids = $3, prompt = $4, updated_at = now() WHERE id = $1", [
    draft.id,
    copies[0],
    copies,
    first.source === "ai" ? sceneOf(first.prompt) : "",
  ]);
  return (await getPhotoPost(draft.id))!;
}

/** Adds copies of library images to a draft's photos, after the ones there. */
export async function addAssetsToDraft(post: PhotoPost, ids: string[], userId: string) {
  if (post.status !== "draft") throw new StudioError("This post is already on Facebook and can't be changed here.", 409);
  if (post.imageIds.length + ids.length > MAX_PHOTOS) throw new StudioError(`A post holds up to ${MAX_PHOTOS} photos; it has ${post.imageIds.length}.`);
  for (const id of ids) await assetImage(id, post.pageId);
  const copies = [];
  for (const id of ids) copies.push(await copyImage(id, { purpose: "post", characterId: null, postId: post.id, inSet: false, userId }));
  const list = [...post.imageIds, ...copies];
  await q("UPDATE photo_posts SET image_id = $2, image_ids = $3, updated_at = now() WHERE id = $1 AND status = 'draft'", [post.id, list[0], list]);
  return { post: (await getPhotoPost(post.id))!, imageIds: copies };
}

/** Adds a copy of the image to a character's reference set on the same Page. */
export async function addToCharacterSet(id: string, pageId: string, characterId: string, userId: string) {
  await assetImage(id, pageId);
  const c = await getCharacter(characterId);
  if (!c || c.pageId !== pageId) throw new StudioError("Character not found.", 404);
  if (c.setIds.length >= LIMITS.set) throw new StudioError(`${c.name}'s reference set holds up to ${LIMITS.set} images. Take one out first.`, 409);
  await copyImage(id, { purpose: "character", characterId, postId: null, inSet: true, userId });
  return (await getCharacter(characterId))!;
}
