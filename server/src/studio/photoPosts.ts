import { randomUUID } from "node:crypto";
import { presetId, sceneLines } from "./ownPresets.js";
import { ENVIRONMENT_IDS, MOOD_IDS, OUTFIT_COLOUR_IDS, PLACE_IDS, SHOT_IDS } from "./presets.js";

/** Photos in one post. Facebook sets no documented limit for attached photos; 10 keeps posts readable. */
export const MAX_PHOTOS = 10;
import { z } from "zod";
import { one, q } from "../db.js";
import { currentWorkspace, pageInWorkspace } from "../workspace.js";
import { GraphError, graphDelete, graphGet, graphPost } from "../facebook/graph.js";
import { imageMime } from "../facebook/imageModels.js";
import { getPageToken } from "../facebook/pages.js";
import { scheduleTimeProblem } from "../facebook/scheduleWindow.js";
import { type MadeGroup, type PostSummary, summarize } from "./postSummary.js";
import { assertKnown } from "./wardrobe.js";
import { HairPickFields } from "./hairPrompt.js";
import { CustomOutfit } from "./wardrobePrompt.js";
import { friendly, getImage, imageBytes, LIMITS, postMessage, StudioError, STYLES, uploadImage } from "./studio.js";

/**
 * Photo posts. Each starts as a draft that the editor saves as you work (prompt, chosen image, caption…),
 * so leaving the page and coming back finds it as it was. Posting turns the draft into a posted record.
 */
export interface PhotoPost {
  id: string;
  pageId: string;
  status: "draft" | "scheduled" | "posted";
  /** "text" goes out as a status update: the caption only, no photo. */
  kind: "photo" | "text";
  characterId: string | null;
  /** The cover: the first of imageIds. */
  imageId: string | null;
  /** Every photo in the post, in order (up to MAX_PHOTOS). */
  imageIds: string[];
  /** Clothes and background photos sent with the prompt (images with purpose "reference"). */
  clothesId: string | null;
  backgroundId: string | null;
  prompt: string;
  style: keyof typeof STYLES;
  /** Shot, mood and place presets (studio/presets.ts) and a whole outfit from the wardrobe catalog, or null. */
  shot: string | null;
  mood: string | null;
  outfit: string | null;
  outfitColour: string | null;
  /** An outfit built from pieces, instead of a whole one. */
  outfitCustom: CustomOutfit | null;
  outfitOccasion: string | null;
  /** A hairstyle from the catalog; null keeps the character's own hair. */
  hair: string | null;
  hairColour: string | null;
  hairBangs: string | null;
  place: string | null;
  environment: string | null;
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
  /** While scheduled: when Facebook will publish it. */
  scheduledFor: string | null;
  /** From Plan a week: its plan, the idea in a few words, and the time picked for it. */
  planId: string | null;
  ideaTitle: string | null;
  plannedFor: string | null;
}

const COLS = `id, page_id, status, kind, character_id, image_id, image_ids, clothes_id, background_id, prompt, style, shot, mood, outfit, outfit_colour, outfit_custom, outfit_occasion, hair, hair_colour, hair_bangs, place, environment, model, aspect, notes, caption, tags_text, ai_label,
  permalink, created_at, updated_at, posted_at, scheduled_for, plan_id, idea_title, planned_for`;
const iso = (d: unknown) => (d ? (d as Date).toISOString() : null);
const row = (r: Record<string, unknown>): PhotoPost => ({
  id: r.id as string,
  pageId: r.page_id as string,
  status: r.status as PhotoPost["status"],
  kind: r.kind === "text" ? "text" : "photo",
  characterId: (r.character_id as string | null) ?? null,
  imageId: (r.image_id as string | null) ?? null,
  imageIds: (r.image_ids as string[] | null) ?? [],
  clothesId: (r.clothes_id as string | null) ?? null,
  backgroundId: (r.background_id as string | null) ?? null,
  prompt: r.prompt as string,
  style: (r.style as PhotoPost["style"]) in STYLES ? (r.style as PhotoPost["style"]) : "phone",
  shot: (r.shot as string | null) ?? null,
  mood: (r.mood as string | null) ?? null,
  outfit: (r.outfit as string | null) ?? null,
  outfitColour: (r.outfit_colour as string | null) ?? null,
  outfitCustom: (r.outfit_custom as CustomOutfit | null) ?? null,
  outfitOccasion: (r.outfit_occasion as string | null) ?? null,
  hair: (r.hair as string | null) ?? null,
  hairColour: (r.hair_colour as string | null) ?? null,
  hairBangs: (r.hair_bangs as string | null) ?? null,
  place: (r.place as string | null) ?? null,
  environment: (r.environment as string | null) ?? null,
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
  scheduledFor: iso(r.scheduled_for),
  planId: (r.plan_id as string | null) ?? null,
  ideaTitle: (r.idea_title as string | null) ?? null,
  plannedFor: iso(r.planned_for),
});

const MAX_DRAFTS = 100;
/** Refuses when `adding` more drafts would pass the Page's limit. */
export async function assertDraftRoom(pageId: string, adding = 1) {
  const n = (await one<{ n: number }>("SELECT count(*)::int AS n FROM photo_posts WHERE page_id = $1 AND status = 'draft'", [pageId]))?.n ?? 0;
  if (n + adding > MAX_DRAFTS) throw new StudioError(n >= MAX_DRAFTS ? `This Page has ${MAX_DRAFTS} drafts. Post or delete some first.` : `This Page has ${n} drafts and can hold ${MAX_DRAFTS}. Post or delete some first.`, 409);
}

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
     ORDER BY p.status = 'posted', p.scheduled_for NULLS LAST, COALESCE(p.posted_at, p.updated_at) DESC LIMIT 300`,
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
  const r = await one<Record<string, unknown>>(`SELECT ${COLS} FROM photo_posts WHERE id = $1 AND ${pageInWorkspace("$2")}`, [id, currentWorkspace()]);
  return r ? row(r) : null;
}

/** For a posted or scheduled post: the exact text Facebook got, and who made the post. */
export async function postedMeta(id: string) {
  const r = await one<{ message: string | null; by_name: string | null }>(
    `SELECT p.message, u.name AS by_name FROM photo_posts p LEFT JOIN users u ON u.id = p.created_by
     WHERE p.id = $1 AND p.status <> 'draft'`,
    [id],
  );
  return r ? { message: r.message ?? "", byName: r.by_name || null } : null;
}

export async function createDraft(pageId: string, userId: string, kind: PhotoPost["kind"] = "photo") {
  await assertDraftRoom(pageId);
  const r = await one<Record<string, unknown>>(
    `INSERT INTO photo_posts (id, page_id, status, created_by, kind) VALUES ($1, $2, 'draft', $3, $4) RETURNING ${COLS}`,
    [randomUUID(), pageId, userId, kind],
  );
  return row(r!);
}

export const DraftFields = z
  .object({
    kind: z.enum(["photo", "text"]),
    characterId: z.uuid().nullable(),
    imageId: z.uuid().nullable(),
    imageIds: z.array(z.uuid()).max(MAX_PHOTOS),
    prompt: z.string().max(LIMITS.prompt),
    style: z.enum(Object.keys(STYLES) as [keyof typeof STYLES, ...(keyof typeof STYLES)[]]),
    shot: presetId(SHOT_IDS).nullable(),
    mood: presetId(MOOD_IDS).nullable(),
    outfit: z.string().min(1).max(80).nullable(),
    outfitColour: z.enum(OUTFIT_COLOUR_IDS).nullable(),
    outfitCustom: CustomOutfit.nullable(),
    outfitOccasion: z.string().min(1).max(80).nullable(),
    ...HairPickFields,
    place: presetId(PLACE_IDS).nullable(),
    environment: z.enum(ENVIRONMENT_IDS).nullable(),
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
  kind: "kind",
  characterId: "character_id",
  imageId: "image_id",
  imageIds: "image_ids",
  prompt: "prompt",
  style: "style",
  shot: "shot",
  mood: "mood",
  outfit: "outfit",
  outfitColour: "outfit_colour",
  outfitCustom: "outfit_custom",
  outfitOccasion: "outfit_occasion",
  hair: "hair",
  hairColour: "hair_colour",
  hairBangs: "hair_bangs",
  place: "place",
  environment: "environment",
  model: "model",
  aspect: "aspect",
  notes: "notes",
  caption: "caption",
  tagsText: "tags_text",
  aiLabel: "ai_label",
};

/**
 * A new image becomes the draft's photo. A draft with several photos keeps them: the person adds the new one or swaps it
 * in. Read again first, because the list may have changed while the image was being made.
 */
export async function chooseNewest(id: string, imageId: string) {
  const post = (await getPhotoPost(id))!;
  return post.imageIds.length > 1 ? post : updateDraft(post, { imageId });
}

/** Saves what changed in a draft. A chosen image must be one made for this draft. */
export async function updateDraft(post: PhotoPost, patch: DraftPatch) {
  if (post.status !== "draft") throw new StudioError("This post is already on Facebook and can't be changed here.", 409);
  // imageIds is the photo list; imageId alone (older clients) means a list of one. The cover is always the first.
  if (patch.imageIds !== undefined) {
    patch = { ...patch, imageIds: [...new Set(patch.imageIds)], imageId: patch.imageIds[0] ?? null };
  } else if (patch.imageId !== undefined) {
    patch = { ...patch, imageIds: patch.imageId ? [patch.imageId] : [] };
  }
  for (const id of patch.imageIds ?? []) {
    const img = await getImage(id);
    if (!img || img.postId !== post.id || img.purpose !== "post") throw new StudioError("That image isn't part of this draft.", 404);
  }
  // A post wears a whole outfit or a custom one, never both; the one just set wins.
  if (patch.outfitCustom) patch = { ...patch, outfit: null, outfitColour: null };
  else if (patch.outfit) patch = { ...patch, outfitCustom: null };
  // Colour and bangs belong to a hairstyle.
  if (patch.hair === null) patch = { ...patch, hairColour: null, hairBangs: null };
  await assertKnown({
    hair: patch.hair !== post.hair ? patch.hair : null,
    outfit: patch.outfit !== post.outfit ? patch.outfit : null,
    outfitOccasion: patch.outfitOccasion !== post.outfitOccasion ? patch.outfitOccasion : null,
    outfitCustom: patch.outfitCustom,
  });
  // Refuses a shot, mood or place that isn't there, so a draft can only store what can be shown again.
  await sceneLines({ shot: patch.shot, mood: patch.mood, place: patch.place });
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

/** Drops a draft's images. A clothes or background photo that a photo elsewhere was made with stays, so that photo's setup can be used again. */
const dropImages = (postId: string) =>
  q(
    `UPDATE ai_images r SET image = NULL WHERE r.post_id = $1
       AND NOT (r.purpose = 'reference' AND EXISTS (SELECT 1 FROM ai_images m WHERE r.id = ANY(m.ref_ids) AND m.image IS NOT NULL AND m.post_id IS DISTINCT FROM r.post_id))`,
    [postId],
  );

/** Empties a draft: its fields go back to blank, it leaves its week plan, and its images are deleted (ratings are kept for model averages). */
export async function clearDraft(post: PhotoPost) {
  if (post.status !== "draft") throw new StudioError("This post is already on Facebook.", 409);
  await dropImages(post.id);
  const r = await one<Record<string, unknown>>(
    `UPDATE photo_posts SET character_id = NULL, image_id = NULL, image_ids = '{}', clothes_id = NULL, background_id = NULL, prompt = '', style = 'phone', shot = NULL, mood = NULL, outfit = NULL, outfit_colour = NULL, outfit_custom = NULL, outfit_occasion = NULL, hair = NULL, hair_colour = NULL, hair_bangs = NULL, place = NULL, environment = NULL, notes = '', caption = '',
       tags_text = '', ai_label = false, plan_id = NULL, idea_title = NULL, planned_for = NULL, updated_at = now()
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
  await dropImages(post.id);
  await q("DELETE FROM photo_posts WHERE id = $1 AND status = 'draft'", [post.id]);
}

/** A photo ready to send: its bytes checked for what Facebook takes. */
async function sendable(post: PhotoPost, id: string) {
  const img = await getImage(id);
  if (!img || img.postId !== post.id) throw new StudioError("A chosen image is no longer available. Pick another one.", 404);
  const bytes = await imageBytes(img.id);
  if (!bytes) throw new StudioError("A chosen image was deleted. Pick another one.", 410);
  const mime = imageMime(bytes);
  if (mime !== "image/jpeg" && mime !== "image/png") throw new StudioError("Facebook takes JPEG or PNG photos; a chosen image is another format. Generate it again.", 415);
  if (bytes.length > 10 * 1024 ** 2) throw new StudioError("Facebook takes photos up to 10 MB; a chosen image is larger.", 413);
  return { bytes, mime };
}
const photoForm = (p: { bytes: Buffer; mime: string }) => {
  const form = new FormData();
  form.set("source", new Blob([new Uint8Array(p.bytes)], { type: p.mime }), p.mime === "image/png" ? "photo.png" : "photo.jpg");
  return form;
};

/** Checks that the draft can go out and gathers what Facebook needs. */
async function readyToSend(post: PhotoPost, hashtags: string[]) {
  if (post.status !== "draft") throw new StudioError(post.status === "scheduled" ? "This post is already scheduled." : "This post is already on Facebook.", 409);
  if (post.imageIds.length > MAX_PHOTOS) throw new StudioError(`A post holds up to ${MAX_PHOTOS} photos.`);
  if (post.kind === "photo" && !post.imageIds.length && !post.imageId) throw new StudioError("Choose an image first.");
  if (!post.caption.trim()) throw new StudioError(post.kind === "text" ? "Write the post first." : "Write a caption first.");
  return { photos: await photosOf(post), token: await tokenFor(post.pageId), message: postMessage(post.caption, hashtags) };
}
async function photosOf(post: PhotoPost) {
  const photos: Awaited<ReturnType<typeof sendable>>[] = [];
  if (post.kind === "text") return photos; // a text post sends no photo, even if the draft once had one
  for (const id of post.imageIds.length ? post.imageIds : post.imageId ? [post.imageId] : []) photos.push(await sendable(post, id));
  return photos;
}
async function tokenFor(pageId: string) {
  const token = await getPageToken(pageId);
  if (!token) throw new StudioError("This Page has no token yet. Connect it in Settings.", 409);
  return token;
}

/**
 * One /feed post holding these photos (Graph API multi-photo post): each is uploaded unpublished, side by side, then
 * attached; the order comes from attached_media's index, not from which upload finishes first. If anything fails, the
 * uploaded photos are deleted. `upload` and `feed` are extra fields for the two steps.
 */
async function sendToFeed(pageId: string, token: string, photos: { bytes: Buffer; mime: string }[], upload: Record<string, string>, feed: Record<string, string>) {
  const sent = await Promise.allSettled(
    photos.map((p) => {
      const form = photoForm(p);
      form.set("published", "false");
      for (const [k, v] of Object.entries(upload)) form.set(k, v);
      return graphPost<{ id: string }>(`${pageId}/photos`, token, form, 120_000);
    }),
  );
  const uploaded = sent.flatMap((r) => (r.status === "fulfilled" ? [r.value.id] : []));
  try {
    const failed = sent.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
    const body = { ...feed };
    uploaded.forEach((id, i) => (body[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id })));
    return await graphPost<{ id: string }>(`${pageId}/feed`, token, body, 60_000);
  } catch (e) {
    await Promise.all(uploaded.map((id) => graphDelete(id, token).catch(() => undefined)));
    throw e;
  }
}

/** Hands a claimed post back as the draft it was. */
const backToDraft = (id: string) =>
  one<Record<string, unknown>>(
    `UPDATE photo_posts SET status = 'draft', message = NULL, fb_post_id = NULL, posted_at = NULL, scheduled_for = NULL, updated_at = now()
     WHERE id = $1 AND status <> 'draft' RETURNING ${COLS}`,
    [id],
  );

const fullLink = (u?: string) => (u ? (u.startsWith("http") ? u : `https://www.facebook.com${u}`) : null);

/**
 * Posts the draft to the Page's feed, now. One photo goes to /photos, several as one /feed post, and a text post (no
 * photos) as a plain /feed status update.
 */
export async function publishDraft(post: PhotoPost, hashtags: string[]) {
  const { photos, token, message } = await readyToSend(post, hashtags);

  // Claim the draft first so a double click can't post it twice.
  const claimed = await q("UPDATE photo_posts SET status = 'posted', message = $2, fb_post_id = 'pending', posted_at = now() WHERE id = $1 AND status = 'draft' RETURNING id", [
    post.id,
    message,
  ]);
  if (!claimed.length) throw new StudioError("This draft is already being posted.", 409);

  let res: { id: string; post_id?: string };
  try {
    if (photos.length === 1) {
      const form = photoForm(photos[0]!);
      form.set("message", message);
      form.set("published", "true");
      res = await graphPost<{ id: string; post_id?: string }>(`${post.pageId}/photos`, token, form, 120_000);
    } else res = await sendToFeed(post.pageId, token, photos, {}, { message });
  } catch (e) {
    await backToDraft(post.id);
    throw new StudioError(friendly(e), 502, { cause: e });
  }
  const fbPostId = res.post_id ?? res.id;
  const permalink = await graphGet<{ permalink_url?: string }>(fbPostId, token, { fields: "permalink_url" })
    .then((r) => fullLink(r.permalink_url))
    .catch(() => null); // posted either way; the link is a convenience
  const r = await one<Record<string, unknown>>(
    `UPDATE photo_posts SET fb_post_id = $2, permalink = $3, tags_text = $4, updated_at = now() WHERE id = $1 RETURNING ${COLS}`,
    [post.id, fbPostId, permalink, hashtags.join(" ")],
  );
  return row(r!);
}

// ---- Scheduling: Facebook holds the post and publishes it, so nothing here has to run at that moment ----

/** A scheduled post on Facebook; returns its id. `temporary` marks photos meant for one (Pages API, "Schedule a post"). */
async function holdOnFacebook(pageId: string, token: string, photos: { bytes: Buffer; mime: string }[], message: string, at: Date) {
  const res = await sendToFeed(pageId, token, photos, { temporary: "true" }, {
    message,
    published: "false",
    scheduled_publish_time: String(Math.floor(at.getTime() / 1000)),
    unpublished_content_type: "SCHEDULED",
  });
  return res.id;
}

/** Gives the draft to Facebook to publish at `at`. If Facebook refuses, it stays a draft and the reason is thrown. */
export async function scheduleDraft(post: PhotoPost, hashtags: string[], at: Date) {
  const problem = scheduleTimeProblem(at);
  if (problem) throw new StudioError(problem);
  const { photos, token, message } = await readyToSend(post, hashtags);

  const claimed = await q(
    "UPDATE photo_posts SET status = 'scheduled', message = $2, fb_post_id = 'pending', scheduled_for = $3, updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING id",
    [post.id, message, at],
  );
  if (!claimed.length) throw new StudioError("This draft is already being posted or scheduled.", 409);

  let fbPostId: string;
  try {
    fbPostId = await holdOnFacebook(post.pageId, token, photos, message, at);
  } catch (e) {
    await backToDraft(post.id);
    throw new StudioError(friendly(e), 502, { cause: e });
  }
  const r = await one<Record<string, unknown>>(`UPDATE photo_posts SET fb_post_id = $2, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [post.id, fbPostId]);
  return row(r!);
}

const scheduledRow = (id: string) =>
  one<{ page_id: string; fb_post_id: string; scheduled_for: Date; updated_at: Date }>(
    "SELECT page_id, fb_post_id, scheduled_for, updated_at FROM photo_posts WHERE id = $1 AND status = 'scheduled'",
    [id],
  );

/** Facebook published it: from now on it's a posted post. */
const nowPosted = (id: string, permalink: string | null) =>
  q("UPDATE photo_posts SET status = 'posted', posted_at = scheduled_for, scheduled_for = NULL, permalink = $2, updated_at = now() WHERE id = $1 AND status = 'scheduled'", [id, permalink]);

/** What Facebook says about a scheduled post; null when it has no such post. */
async function askFacebook(fbPostId: string, token: string) {
  try {
    return await graphGet<{ is_published?: boolean; permalink_url?: string }>(fbPostId, token, { fields: "is_published,permalink_url" });
  } catch (e) {
    if (e instanceof GraphError && e.isMissing) return null;
    throw e;
  }
}

/**
 * Removes the scheduled post from Facebook and brings the draft back. Facebook is asked first whether it already went
 * live: the same DELETE would take a live post down.
 */
export async function cancelSchedule(post: PhotoPost) {
  const s = await scheduledRow(post.id);
  if (!s) throw new StudioError("This post isn't scheduled.", 409);
  const token = await getPageToken(s.page_id);
  if (!token) throw new StudioError("This Page has no token yet. Connect it in Settings.", 409);
  let live = false;
  try {
    let fbId: string | null = s.fb_post_id;
    if (fbId === "pending") {
      // The request that scheduled it is still running, or died before saving Facebook's id: find it by its time.
      if (Date.now() - s.updated_at.getTime() < 5 * 60_000) throw new StudioError("Facebook is still taking this post. Try again in a few minutes.", 409);
      const held = await graphGet<{ data: { id: string; scheduled_publish_time?: number }[] }>(`${s.page_id}/scheduled_posts`, token, { fields: "id,scheduled_publish_time", limit: 100 });
      fbId = held.data.find((p) => Number(p.scheduled_publish_time) === Math.floor(s.scheduled_for.getTime() / 1000))?.id ?? null;
    }
    const there = fbId ? await askFacebook(fbId, token) : null;
    if (there?.is_published) {
      live = true;
      await nowPosted(post.id, fullLink(there.permalink_url));
    } else if (fbId && there) await graphDelete(fbId, token);
  } catch (e) {
    if (e instanceof StudioError) throw e;
    throw new StudioError(`Still scheduled. ${friendly(e)}`, 502, { cause: e });
  }
  if (live) throw new StudioError("Facebook has already published this post.", 409);
  const r = await backToDraft(post.id);
  if (!r) throw new StudioError("This post isn't scheduled.", 409);
  return row(r);
}

/** Closer than this to going out, a post stays put: Facebook could publish it while it is being moved. */
const MOVE_CUTOFF_MS = 3 * 60_000;

/**
 * Moves a scheduled post to another time. Meta documents no way to change the time of a post it already holds, so a
 * copy is scheduled at the new time first and only then is the old one removed: if Facebook refuses, the post keeps its
 * time. Whichever of two simultaneous changes saves first wins; the other removes its own copy.
 */
export async function reschedulePost(post: PhotoPost, at: Date) {
  const s = await scheduledRow(post.id);
  if (!s) throw new StudioError("This post isn't scheduled.", 409);
  if (s.scheduled_for.getTime() === at.getTime()) return post;
  const problem = scheduleTimeProblem(at);
  if (problem) throw new StudioError(problem);
  if (s.fb_post_id === "pending") throw new StudioError("Facebook is still taking this post. Try again in a few minutes.", 409);
  if (s.scheduled_for.getTime() - Date.now() < MOVE_CUTOFF_MS) throw new StudioError("This post is about to go out, so it can't be moved.", 409);
  const token = await tokenFor(s.page_id);
  const photos = await photosOf(post);
  if (!photos.length && post.kind === "photo") throw new StudioError("This post's photos are gone, so it can't be moved.", 410);
  const message = (await postedMeta(post.id))?.message ?? "";

  let copy: string;
  try {
    copy = await holdOnFacebook(s.page_id, token, photos, message, at);
  } catch (e) {
    throw new StudioError(`Facebook refused the new time. ${friendly(e)}`, 502);
  }
  /** Takes the new copy back, so the post can't go out twice. */
  const undo = () =>
    graphDelete(copy, token).catch(() => {
      throw new StudioError(`Couldn't finish the move, and this post may now be scheduled twice. Check ${at.toISOString().slice(0, 10)} in Facebook's planner.`, 502);
    });
  try {
    const old = await askFacebook(s.fb_post_id, token);
    if (old?.is_published) {
      await undo();
      await nowPosted(post.id, fullLink(old.permalink_url));
      throw new StudioError("Facebook has already published this post.", 409);
    }
    if (old) {
      await graphDelete(s.fb_post_id, token).catch(async (e) => {
        // The delete may have worked and only its answer got lost.
        if (await askFacebook(s.fb_post_id, token)) throw e;
      });
    }
  } catch (e) {
    if (e instanceof StudioError) throw e;
    await undo();
    throw new StudioError(`Facebook couldn't release the old time. ${friendly(e)}`, 502);
  }
  const r = await one<Record<string, unknown>>(
    `UPDATE photo_posts SET fb_post_id = $2, scheduled_for = $3, updated_at = now() WHERE id = $1 AND status = 'scheduled' AND fb_post_id = $4 RETURNING ${COLS}`,
    [post.id, copy, at, s.fb_post_id],
  );
  if (!r) {
    await undo();
    throw new StudioError("This post was changed somewhere else. Reload to see it.", 409);
  }
  return row(r);
}

/**
 * Moves this Page's scheduled posts to posted once Facebook has published them. Only asks about those whose time has
 * passed, so it is usually free. Never throws: one Facebook can't confirm yet stays scheduled for the next check.
 */
export async function settleScheduled(pageId: string) {
  try {
    const due = await q<{ id: string; fb_post_id: string }>(
      "SELECT id, fb_post_id FROM photo_posts WHERE page_id = $1 AND status = 'scheduled' AND scheduled_for <= now() AND fb_post_id <> 'pending' ORDER BY scheduled_for LIMIT 20",
      [pageId],
    );
    const token = due.length ? await getPageToken(pageId) : null;
    if (!token) return;
    await Promise.all(
      due.map(async (p) => {
        const there = await askFacebook(p.fb_post_id, token).catch(() => null);
        if (there?.is_published) await nowPosted(p.id, fullLink(there.permalink_url));
      }),
    );
  } catch (e) {
    console.error("Checking scheduled posts failed:", friendly(e));
  }
}
