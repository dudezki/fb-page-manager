import { randomUUID } from "node:crypto";
import { MOOD_IDS, SHOT_IDS } from "./presets.js";
import { z } from "zod";
import { one, q } from "../db.js";
import { graphGet, graphPost } from "../facebook/graph.js";
import { imageMime } from "../facebook/imageModels.js";
import { getPageToken } from "../facebook/pages.js";
import { type MadeGroup, type PostSummary, summarize } from "./postSummary.js";
import { friendly, getImage, imageBytes, LIMITS, postMessage, StudioError, STYLES, uploadImage } from "./studio.js";

/**
 * Photo posts. Each starts as a draft that the editor saves as you work (prompt, chosen image, caption…),
 * so leaving the page and coming back finds it as it was. Posting turns the draft into a posted record.
 */
export interface PhotoPost {
  id: string;
  pageId: string;
  status: "draft" | "posted";
  characterId: string | null;
  imageId: string | null;
  /** Clothes and background photos sent with the prompt (images with purpose "reference"). */
  clothesId: string | null;
  backgroundId: string | null;
  prompt: string;
  style: keyof typeof STYLES;
  /** Shot and mood presets (studio/presets.ts), or null. */
  shot: string | null;
  mood: string | null;
  model: string | null;
  aspect: "16:9" | "9:16" | "1:1" | "4:5";
  notes: string;
  caption: string;
  tagsText: string;
  aiLabel: boolean;
  permalink: string | null;
  createdAt: string;
  updatedAt: string;
  postedAt: string | null;
}

const COLS = `id, page_id, status, character_id, image_id, clothes_id, background_id, prompt, style, shot, mood, model, aspect, notes, caption, tags_text, ai_label,
  permalink, created_at, updated_at, posted_at`;
const iso = (d: unknown) => (d ? (d as Date).toISOString() : null);
const row = (r: Record<string, unknown>): PhotoPost => ({
  id: r.id as string,
  pageId: r.page_id as string,
  status: r.status as PhotoPost["status"],
  characterId: (r.character_id as string | null) ?? null,
  imageId: (r.image_id as string | null) ?? null,
  clothesId: (r.clothes_id as string | null) ?? null,
  backgroundId: (r.background_id as string | null) ?? null,
  prompt: r.prompt as string,
  style: (r.style as PhotoPost["style"]) in STYLES ? (r.style as PhotoPost["style"]) : "phone",
  shot: (r.shot as string | null) ?? null,
  mood: (r.mood as string | null) ?? null,
  model: (r.model as string | null) ?? null,
  aspect: r.aspect as PhotoPost["aspect"],
  notes: r.notes as string,
  caption: r.caption as string,
  tagsText: r.tags_text as string,
  aiLabel: Boolean(r.ai_label),
  permalink: (r.permalink as string | null) ?? null,
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
  postedAt: iso(r.posted_at),
});

const MAX_DRAFTS = 100;

export type PhotoPostListItem = PhotoPost & { summary: PostSummary };

const P_COLS = COLS.split(",")
  .map((c) => `p.${c.trim()}`)
  .join(", ");

export async function listPhotoPosts(pageId: string): Promise<PhotoPostListItem[]> {
  const rows = await q<Record<string, unknown>>(
    `SELECT ${P_COLS}, c.name AS character_name, u.name AS by_name, ci.model AS chosen_model, ci.source AS chosen_source,
       COALESCE((SELECT json_agg(json_build_object('model', g.model, 'source', g.source, 'n', g.n, 'cost', g.cost))
                 FROM (SELECT model, source, count(*)::int AS n, sum(cost_usd)::float8 AS cost
                       FROM ai_images WHERE post_id = p.id AND purpose = 'post' GROUP BY model, source) g), '[]') AS made
     FROM photo_posts p
     LEFT JOIN characters c ON c.id = p.character_id
     LEFT JOIN users u ON u.id = p.created_by
     LEFT JOIN ai_images ci ON ci.id = p.image_id
     WHERE p.page_id = $1
     ORDER BY p.status = 'posted', COALESCE(p.posted_at, p.updated_at) DESC LIMIT 300`,
    [pageId],
  );
  return rows.map((r) => ({
    ...row(r),
    summary: summarize(
      r.made as MadeGroup[],
      { model: (r.chosen_model as string | null) ?? null, source: (r.chosen_source as string | null) ?? null },
      { character: (r.character_name as string | null) ?? null, by: (r.by_name as string | null) ?? null },
    ),
  }));
}

export async function getPhotoPost(id: string) {
  const r = await one<Record<string, unknown>>(`SELECT ${COLS} FROM photo_posts WHERE id = $1`, [id]);
  return r ? row(r) : null;
}

/** For a posted post: the exact text Facebook got, and who made the post. */
export async function postedMeta(id: string) {
  const r = await one<{ message: string | null; by_name: string | null }>(
    `SELECT p.message, u.name AS by_name FROM photo_posts p LEFT JOIN users u ON u.id = p.created_by
     WHERE p.id = $1 AND p.status = 'posted'`,
    [id],
  );
  return r ? { message: r.message ?? "", byName: r.by_name || null } : null;
}

export async function createDraft(pageId: string, userId: string) {
  const n = (await one<{ n: number }>("SELECT count(*)::int AS n FROM photo_posts WHERE page_id = $1 AND status = 'draft'", [pageId]))?.n ?? 0;
  if (n >= MAX_DRAFTS) throw new StudioError(`This Page has ${MAX_DRAFTS} drafts. Post or delete some first.`, 409);
  const r = await one<Record<string, unknown>>(
    `INSERT INTO photo_posts (id, page_id, status, created_by) VALUES ($1, $2, 'draft', $3) RETURNING ${COLS}`,
    [randomUUID(), pageId, userId],
  );
  return row(r!);
}

export const DraftFields = z
  .object({
    characterId: z.uuid().nullable(),
    imageId: z.uuid().nullable(),
    prompt: z.string().max(LIMITS.prompt),
    style: z.enum(Object.keys(STYLES) as [keyof typeof STYLES, ...(keyof typeof STYLES)[]]),
    shot: z.enum(SHOT_IDS).nullable(),
    mood: z.enum(MOOD_IDS).nullable(),
    model: z.string().max(200).nullable(),
    aspect: z.enum(["16:9", "9:16", "1:1", "4:5"]),
    notes: z.string().max(LIMITS.notes),
    caption: z.string().max(LIMITS.caption),
    tagsText: z.string().max(1000),
    aiLabel: z.boolean(),
  })
  .partial()
  .strict();
export type DraftPatch = z.infer<typeof DraftFields>;

const COLUMN: Record<keyof DraftPatch, string> = {
  characterId: "character_id",
  imageId: "image_id",
  prompt: "prompt",
  style: "style",
  shot: "shot",
  mood: "mood",
  model: "model",
  aspect: "aspect",
  notes: "notes",
  caption: "caption",
  tagsText: "tags_text",
  aiLabel: "ai_label",
};

/** Saves what changed in a draft. A chosen image must be one made for this draft. */
export async function updateDraft(post: PhotoPost, patch: DraftPatch) {
  if (post.status !== "draft") throw new StudioError("This post is already on Facebook and can't be changed here.", 409);
  if (patch.imageId) {
    const img = await getImage(patch.imageId);
    if (!img || img.postId !== post.id) throw new StudioError("That image isn't part of this draft.", 404);
  }
  const keys = (Object.keys(patch) as (keyof DraftPatch)[]).filter((k) => patch[k] !== undefined);
  if (!keys.length) return post;
  const sets = keys.map((k, i) => `${COLUMN[k]} = $${i + 2}`);
  const r = await one<Record<string, unknown>>(
    `UPDATE photo_posts SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING ${COLS}`,
    [post.id, ...keys.map((k) => patch[k])],
  );
  if (!r) throw new StudioError("This post is already on Facebook and can't be changed here.", 409);
  return row(r);
}

/** Empties a draft: its fields go back to blank and its images are deleted (ratings are kept for model averages). */
export async function clearDraft(post: PhotoPost) {
  if (post.status !== "draft") throw new StudioError("This post is already on Facebook.", 409);
  await q("UPDATE ai_images SET image = NULL WHERE post_id = $1", [post.id]);
  const r = await one<Record<string, unknown>>(
    `UPDATE photo_posts SET character_id = NULL, image_id = NULL, clothes_id = NULL, background_id = NULL, prompt = '', style = 'phone', shot = NULL, mood = NULL, notes = '', caption = '',
       tags_text = '', ai_label = true, updated_at = now()
     WHERE id = $1 AND status = 'draft' RETURNING ${COLS}`,
    [post.id],
  );
  return row(r!);
}

export type ReferenceKind = "clothes" | "background";
const REF_COLUMN: Record<ReferenceKind, string> = { clothes: "clothes_id", background: "background_id" };

/** Drops a reference photo's bytes once nothing points at it: images already made with it keep it, so their record stays whole. */
async function releaseReference(id: string | null) {
  if (!id) return;
  await q(
    `UPDATE ai_images SET image = NULL WHERE id = $1 AND purpose = 'reference'
       AND NOT EXISTS (SELECT 1 FROM ai_images m WHERE $1 = ANY(m.ref_ids))
       AND NOT EXISTS (SELECT 1 FROM photo_posts p WHERE p.clothes_id = $1 OR p.background_id = $1)`,
    [id],
  );
}

/** Attaches a clothes or background photo to a draft, replacing the one there. */
export async function setReference(post: PhotoPost, kind: ReferenceKind, jpeg: Buffer, userId: string) {
  if (post.status !== "draft") throw new StudioError("This post is already on Facebook and can't be changed here.", 409);
  const image = await uploadImage({ pageId: post.pageId, userId, purpose: "reference", characterId: null, jpeg, postId: post.id });
  const before = kind === "clothes" ? post.clothesId : post.backgroundId;
  const r = await one<Record<string, unknown>>(
    `UPDATE photo_posts SET ${REF_COLUMN[kind]} = $2, updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING ${COLS}`,
    [post.id, image.id],
  );
  if (!r) throw new StudioError("This post is already on Facebook and can't be changed here.", 409);
  await releaseReference(before);
  return row(r);
}

/** Takes a clothes or background photo off a draft. */
export async function removeReference(post: PhotoPost, kind: ReferenceKind) {
  if (post.status !== "draft") throw new StudioError("This post is already on Facebook and can't be changed here.", 409);
  const before = kind === "clothes" ? post.clothesId : post.backgroundId;
  const r = await one<Record<string, unknown>>(
    `UPDATE photo_posts SET ${REF_COLUMN[kind]} = NULL, updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING ${COLS}`,
    [post.id],
  );
  if (!r) throw new StudioError("This post is already on Facebook and can't be changed here.", 409);
  await releaseReference(before);
  return row(r);
}

/** Deletes a draft and its images. Posted records stay: they are the list of what went out. */
export async function deleteDraft(post: PhotoPost) {
  if (post.status !== "draft") throw new StudioError("Posts already on Facebook stay in the list.", 409);
  await q("UPDATE ai_images SET image = NULL WHERE post_id = $1", [post.id]);
  await q("DELETE FROM photo_posts WHERE id = $1 AND status = 'draft'", [post.id]);
}

/** Posts the draft's chosen image with its caption to the Page's feed, now. */
export async function publishDraft(post: PhotoPost, hashtags: string[]) {
  if (post.status !== "draft") throw new StudioError("This post is already on Facebook.", 409);
  if (!post.imageId) throw new StudioError("Choose an image first.");
  const img = await getImage(post.imageId);
  if (!img || img.postId !== post.id) throw new StudioError("That image is no longer available. Pick another one.", 404);
  const bytes = await imageBytes(img.id);
  if (!bytes) throw new StudioError("That image was deleted. Pick another one.", 410);
  const mime = imageMime(bytes);
  if (mime !== "image/jpeg" && mime !== "image/png") throw new StudioError("Facebook takes JPEG or PNG photos; this image is another format. Generate it again.", 415);
  if (bytes.length > 10 * 1024 ** 2) throw new StudioError("Facebook takes photos up to 10 MB; this image is larger.", 413);
  const message = postMessage(post.caption, hashtags);
  if (!post.caption.trim()) throw new StudioError("Write a caption first.");
  const token = await getPageToken(post.pageId);
  if (!token) throw new StudioError("This Page has no token yet. Connect it in Settings.", 409);

  // Claim the draft first so a double click can't post it twice.
  const claimed = await q("UPDATE photo_posts SET status = 'posted', message = $2, fb_post_id = 'pending', posted_at = now() WHERE id = $1 AND status = 'draft' RETURNING id", [
    post.id,
    message,
  ]);
  if (!claimed.length) throw new StudioError("This draft is already being posted.", 409);

  const form = new FormData();
  form.set("source", new Blob([new Uint8Array(bytes)], { type: mime }), mime === "image/png" ? "photo.png" : "photo.jpg");
  form.set("message", message);
  form.set("published", "true");
  let res: { id: string; post_id?: string };
  try {
    res = await graphPost<{ id: string; post_id?: string }>(`${post.pageId}/photos`, token, form, 120_000);
  } catch (e) {
    // Not posted: hand the draft back as it was.
    await q("UPDATE photo_posts SET status = 'draft', message = NULL, fb_post_id = NULL, posted_at = NULL WHERE id = $1", [post.id]);
    throw new StudioError(friendly(e), 502);
  }
  const fbPostId = res.post_id ?? res.id;
  const permalink = await graphGet<{ permalink_url?: string }>(fbPostId, token, { fields: "permalink_url" })
    .then((r) => (r.permalink_url ? (r.permalink_url.startsWith("http") ? r.permalink_url : `https://www.facebook.com${r.permalink_url}`) : null))
    .catch(() => null); // posted either way; the link is a convenience
  const r = await one<Record<string, unknown>>(
    `UPDATE photo_posts SET fb_post_id = $2, permalink = $3, tags_text = $4, updated_at = now() WHERE id = $1 RETURNING ${COLS}`,
    [post.id, fbPostId, permalink, hashtags.join(" ")],
  );
  return row(r!);
}
