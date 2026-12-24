import crypto from "node:crypto";
import { createGateway, gateway } from "@ai-sdk/gateway";
import { savedGatewayKey } from "../ai/gatewayKey.js";
import { assertBudget } from "../spend/spend.js";
import { experimental_getVideoStatus as getVideoStatus, experimental_startVideo as startVideo, type JSONValue } from "ai";
import { blobInfo, deleteBlobs, putObject, readRange, signedGet, signedPut } from "../batches/media.js";
import { createBatch, updateBatch } from "../batches/repository.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { currentWorkspace, inPageWorkspace, mayUsePlatformKeys, pageInWorkspace } from "../workspace.js";
import { imageMime } from "../facebook/imageModels.js";
import { getSettings } from "../settings.js";
import {
  CLIP_MAX_BYTES,
  CLIP_TYPES,
  clipProblem,
  estimateUsd,
  FALLBACK_PRICES,
  friendlyMotionError,
  MOTION_MODEL,
  imageSize,
  pictureProblem,
  pictureUsable,
  PICTURE_MAX_BYTES,
  pricesFromModelEntry,
  reportedCost,
  type Mode,
  type Orientation,
} from "./rules.js";

/**
 * Motion videos: a Page's saved character, moved like a clip of a real person, by Kling motion control through
 * Vercel AI Gateway (`experimental_startVideo` / `experimental_getVideoStatus` from the AI SDK).
 *
 * A video takes minutes, longer than one request may run, so a job is started and left: AI Gateway calls the signed
 * webhook (routes/motion.ts) when it ends, and the open page checks the status as a fallback. Either way `refresh`
 * fetches the finished video into the private R2 bucket. Super admin only (see the role table in DEPLOY.md).
 */

export class MotionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type MotionStatus = "draft" | "running" | "done" | "failed" | "stopped" | "saved" | "deleted";

export interface MotionVideo {
  id: string;
  pageId: string;
  characterId: string | null;
  characterName: string | null;
  imageId: string | null;
  title: string;
  format: "reel" | "video";
  prompt: string;
  orientation: Orientation;
  keepSound: boolean;
  mode: Mode;
  clipName: string;
  clipSec: number | null;
  status: MotionStatus;
  model: string;
  error: string | null;
  hasResult: boolean;
  estCostUsd: number | null;
  costUsd: number | null;
  batchId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

const num = (v: unknown) => (v == null ? null : Number(v));
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

const COLS = `m.*, c.name AS character_name`;
const FROM = `FROM motion_videos m LEFT JOIN characters c ON c.id = m.character_id`;

function row(r: Record<string, unknown>): MotionVideo {
  return {
    id: r.id as string,
    pageId: r.page_id as string,
    characterId: (r.character_id as string) ?? null,
    characterName: (r.character_name as string) ?? null,
    imageId: (r.image_id as string) ?? null,
    title: r.title as string,
    format: r.format as "reel" | "video",
    prompt: r.prompt as string,
    orientation: r.orientation as Orientation,
    keepSound: Boolean(r.keep_sound),
    mode: r.mode as Mode,
    clipName: r.clip_name as string,
    clipSec: num(r.clip_sec),
    status: r.status as MotionStatus,
    model: r.model as string,
    error: (r.error as string) ?? null,
    hasResult: !!r.result_path,
    estCostUsd: num(r.est_cost_usd),
    costUsd: num(r.cost_usd),
    batchId: (r.batch_id as string) ?? null,
    createdAt: iso(r.created_at)!,
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
  };
}

async function load(id: string) {
  return one<Record<string, unknown>>(`SELECT ${COLS} ${FROM} WHERE m.id = $1 AND ${pageInWorkspace("$2", "m.page_id")}`, [id, currentWorkspace()]);
}

export async function getMotion(id: string): Promise<MotionVideo | null> {
  const r = await load(id);
  return r ? row(r) : null;
}

/** The newest attempt on a Page that still needs the person: running, or finished but not yet saved or deleted. */
export async function openMotion(pageId: string): Promise<MotionVideo | null> {
  const r = await one<Record<string, unknown>>(
    `SELECT ${COLS} ${FROM} WHERE m.page_id = $1 AND m.status IN ('running','done','failed','stopped') ORDER BY m.created_at DESC LIMIT 1`,
    [pageId],
  );
  return r ? row(r) : null;
}

// ---- Prices and the monthly cap -----------------------------------------------------------

let priceCache: { at: number; prices: Record<Mode, number> } | null = null;

/** Per-second prices from AI Gateway's public model list, kept for an hour. Falls back to the published rates. */
export async function prices(): Promise<Record<Mode, number>> {
  if (priceCache && Date.now() - priceCache.at < 3_600_000) return priceCache.prices;
  try {
    const res = await fetch("https://ai-gateway.vercel.sh/v1/models", { signal: AbortSignal.timeout(8000) });
    const list = res.ok ? ((await res.json()) as { data?: { id?: string }[] }).data : null;
    priceCache = { at: Date.now(), prices: pricesFromModelEntry(list?.find((m) => m.id === MOTION_MODEL) ?? null) };
  } catch {
    priceCache = { at: Date.now() - 3_000_000, prices: { ...FALLBACK_PRICES } }; // try again in 10 minutes
  }
  return priceCache.prices;
}

/** Spent (reported cost, else the estimate) on motion videos since the start of this calendar month (UTC). */
export async function monthSpend(): Promise<number> {
  const r = await one<{ total: string | null }>(
    `SELECT sum(coalesce(cost_usd, est_cost_usd)) AS total FROM motion_videos
     WHERE started_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AND status IN ('running','done','stopped','saved','deleted') AND ${pageInWorkspace("$1")}`,
    [currentWorkspace()],
  );
  return Number(r?.total ?? 0);
}

export async function budget() {
  const [settings, spent, p] = await Promise.all([getSettings(), monthSpend(), prices()]);
  return { capUsd: settings.motionMonthlyCapUsd, spentUsd: Math.round(spent * 100) / 100, prices: p };
}

// ---- Pictures -----------------------------------------------------------------------------

/** A character's pictures with whether Kling can use them (JPEG or PNG under 10 MB). The reference set comes first. */
export async function pictures(characterId: string) {
  const rows = await q<{ id: string; head: Buffer; size: number; in_set: boolean }>(
    `SELECT id, substring(image from 1 for 16) AS head, octet_length(image) AS size, in_set FROM ai_images
     WHERE character_id = $1 AND purpose = 'character' AND image IS NOT NULL
     ORDER BY in_set DESC, created_at DESC LIMIT 24`,
    [characterId],
  );
  return rows.map((r) => {
    const mime = imageMime(Buffer.from(r.head));
    const usable = pictureUsable(mime) && Number(r.size) <= PICTURE_MAX_BYTES;
    return { id: r.id, inSet: r.in_set, usable, why: usable ? null : mime === "image/webp" ? "WebP: Kling takes JPEG or PNG" : "Too large or not JPEG/PNG" };
  });
}

// ---- Draft and clip upload ----------------------------------------------------------------

const clipKey = (id: string, name: string) => {
  const safe = name.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "clip.mp4";
  return `motion/${id}/clip-${crypto.randomBytes(6).toString("hex")}-${safe}`;
};

/** Makes a draft attempt and a signed link the browser PUTs the clip to. */
export async function createDraft(pageId: string, userId: string, clip: { name: string; size: number; contentType: string }) {
  if (!(CLIP_TYPES as readonly string[]).includes(clip.contentType)) throw new MotionError("Use an MP4 or MOV clip.");
  if (clip.size <= 0 || clip.size > CLIP_MAX_BYTES) throw new MotionError("The clip must be under 100 MB.");
  const id = crypto.randomUUID();
  const key = clipKey(id, clip.name);
  await q(`INSERT INTO motion_videos (id, page_id, clip_path, clip_name, created_by) VALUES ($1, $2, $3, $4, $5)`, [id, pageId, key, clip.name.slice(0, 200), userId]);
  return { id, url: await signedPut(key) };
}

/**
 * Your own picture instead of a character's. The browser uploads it straight to the private bucket (a picture can be
 * larger than a request may carry); `start` checks it. It belongs to this video only and is deleted with the clip.
 */
export async function pictureUpload(id: string, p: { size: number; contentType: string }) {
  const r = await load(id);
  if (!r) throw new MotionError("Motion video not found.", 404);
  if (r.status !== "draft") throw new MotionError("This video was already started.", 409);
  if (!pictureUsable(p.contentType)) throw new MotionError("Kling takes JPEG or PNG. Save it as one of those, or choose another picture.");
  if (p.size <= 0 || p.size > PICTURE_MAX_BYTES) throw new MotionError("The picture must be under 10 MB.");
  const key = `motion/${id}/upload-${crypto.randomBytes(6).toString("hex")}.${p.contentType === "image/png" ? "png" : "jpg"}`;
  if (r.picture_path) await deleteBlobs([r.picture_path as string]);
  await q(`UPDATE motion_videos SET picture_path = $2 WHERE id = $1`, [id, key]);
  return { url: await signedPut(key) };
}

/** Checks the uploaded picture itself, not what the browser said about it. */
async function uploadedPicture(id: string, key: string | null) {
  const again = "Your picture didn't finish uploading. Choose it again.";
  if (!key?.startsWith(`motion/${id}/upload-`)) throw new MotionError(again);
  const info = await blobInfo(key);
  if (!info) throw new MotionError(again);
  if (info.size > PICTURE_MAX_BYTES) throw new MotionError("The picture must be under 10 MB.");
  const head = Buffer.from(await (await readRange(key, 0, Math.min(info.size, 256 * 1024) - 1)).arrayBuffer());
  if (!pictureUsable(imageMime(head))) throw new MotionError("Kling takes JPEG or PNG. Save it as one of those, or choose another picture.");
  const problem = pictureProblem(imageSize(head));
  if (problem) throw new MotionError(problem);
  return key;
}

// ---- Start --------------------------------------------------------------------------------

export interface StartInput {
  /** A character's picture, or the picture uploaded with `pictureUpload`. */
  source: "character" | "upload";
  characterId: string | null;
  imageId: string | null;
  title: string;
  format: "reel" | "video";
  prompt: string;
  orientation: Orientation;
  keepSound: boolean;
  mode: Mode;
  clipSec: number;
  clipWidth: number | null;
  clipHeight: number | null;
}

/** The Page's or the workspace's AI Gateway key when there is one, else the app's sign-in. Start and status checks use the same Page. */
const model = async (pageId: string) => {
  const apiKey = await savedGatewayKey(pageId);
  if (!apiKey && !mayUsePlatformKeys()) throw new MotionError("Motion videos need a Vercel AI Gateway key. The super admin can add one in Settings.", 503);
  return (apiKey ? createGateway({ apiKey }) : gateway).videoModel(MOTION_MODEL);
};

export async function start(id: string, input: StartInput): Promise<MotionVideo> {
  const r = await load(id);
  if (!r) throw new MotionError("Motion video not found.", 404);
  if (r.status !== "draft") throw new MotionError("This video was already started.", 409);
  const pageId = r.page_id as string;

  let picture: { image: Buffer; mime: string } | { key: string };
  if (input.source === "character") {
    const character = input.characterId
      ? await one<{ page_id: string; name: string }>("SELECT page_id, name FROM characters WHERE id = $1", [input.characterId])
      : null;
    if (!character || character.page_id !== pageId) throw new MotionError("Character not found on this Page.", 404);
    const img = input.imageId ? await one<{ image: Buffer | null; character_id: string | null }>("SELECT image, character_id FROM ai_images WHERE id = $1", [input.imageId]) : null;
    if (!img?.image || img.character_id !== input.characterId) throw new MotionError("That picture isn't one of this character's.", 404);
    const mime = imageMime(img.image);
    if (!pictureUsable(mime)) throw new MotionError("Kling takes JPEG or PNG pictures. Pick another picture of this character.");
    if (img.image.length > PICTURE_MAX_BYTES) throw new MotionError("That picture is over 10 MB. Pick another.");
    picture = { image: img.image, mime: mime! };
  } else {
    picture = { key: await uploadedPicture(id, (r.picture_path as string) ?? null) };
  }

  const info = r.clip_path ? await blobInfo(r.clip_path as string) : null;
  if (!info) throw new MotionError("The clip didn't finish uploading. Choose it again.");
  if (!(CLIP_TYPES as readonly string[]).includes(info.contentType)) {
    await deleteBlobs([r.clip_path as string]);
    throw new MotionError("Use an MP4 or MOV clip.");
  }
  const problem = clipProblem({ sec: input.clipSec, width: input.clipWidth, height: input.clipHeight, bytes: info.size }, input.orientation);
  if (problem) throw new MotionError(problem);

  await assertBudget();
  const { capUsd, spentUsd, prices: p } = await budget();
  const est = estimateUsd(input.clipSec, input.orientation, p[input.mode]);
  if (capUsd <= 0) throw new MotionError("Motion videos are turned off: the monthly limit in Settings is $0.", 403);
  if (spentUsd + est > capUsd)
    throw new MotionError(`This video (about $${est.toFixed(2)}) would pass this month's motion video limit of $${capUsd.toFixed(2)} ($${spentUsd.toFixed(2)} used). Raise it in Settings.`, 403);

  // Claim the draft before calling Kling, so a double click can't start two paid jobs.
  const claimed = await one(
    `UPDATE motion_videos SET status = 'running', character_id = $2, image_id = $3, title = $4, format = $5, prompt = $6, orientation = $7,
       keep_sound = $8, mode = $9, clip_bytes = $10, clip_sec = $11, clip_width = $12, clip_height = $13, est_cost_usd = $14,
       started_at = now(), error = NULL
     WHERE id = $1 AND status = 'draft' RETURNING id`,
    [id, input.source === "character" ? input.characterId : null, input.source === "character" ? input.imageId : null, input.title, input.format, input.prompt, input.orientation, input.keepSound, input.mode, info.size, input.clipSec, input.clipWidth, input.clipHeight, est],
  );
  if (!claimed) throw new MotionError("This video was already started.", 409);

  try {
    // Both go as signed links: AI Gateway refuses job requests over 300 KB, so pictures can't travel inline.
    let pictureKey: string;
    if ("key" in picture) pictureKey = picture.key;
    else {
      pictureKey = `motion/${id}/picture-${crypto.randomBytes(6).toString("hex")}.${picture.mime === "image/png" ? "png" : "jpg"}`;
      await putObject(pictureKey, picture.image, picture.mime);
      if (r.picture_path) await deleteBlobs([r.picture_path as string]); // an upload chosen earlier, then switched away from
      await q(`UPDATE motion_videos SET picture_path = $2 WHERE id = $1`, [id, pictureKey]);
    }
    const imageUrl = await signedGet(pictureKey, 2 * 60 * 60);
    const videoUrl = await signedGet(r.clip_path as string, 2 * 60 * 60);
    const webhookUrl = config.appUrl.startsWith("https://") ? `${config.appUrl}/api/webhooks/motion/${id}` : undefined;
    const started = await startVideo({
      model: await model(pageId),
      prompt: input.prompt ? { image: imageUrl, text: input.prompt } : { image: imageUrl },
      providerOptions: {
        klingai: { videoUrl, characterOrientation: input.orientation, mode: input.mode, keepOriginalSound: input.keepSound ? "yes" : "no" },
      },
      webhookUrl,
    });
    const g = (started.providerMetadata as { gateway?: { asyncJob?: { jobId?: string; webhookSigningSecret?: string } } } | undefined)?.gateway?.asyncJob;
    await q(`UPDATE motion_videos SET operation = $2, job_id = $3, webhook_secret = $4, checked_at = now() WHERE id = $1`, [
      id,
      JSON.stringify(started.operation),
      g?.jobId ?? null,
      g?.webhookSigningSecret ?? null,
    ]);
  } catch (e) {
    const message = friendlyMotionError(e instanceof Error ? e.message : String(e));
    // Nothing reached Kling, so nothing is charged: count it as failed, not as spend.
    await q(`UPDATE motion_videos SET status = 'failed', error = $2, est_cost_usd = 0, finished_at = now() WHERE id = $1`, [id, message]);
  }
  return (await getMotion(id))!;
}

// ---- Status -------------------------------------------------------------------------------

/**
 * Checks a running job with AI Gateway and, once Kling is done, stores the video. Safe to call from several places at
 * once: a short lease (checked_at) lets only one caller check at a time, at most every `minGapSec` seconds.
 */
export async function refresh(id: string, minGapSec = 8): Promise<MotionVideo | null> {
  const lease = await one<Record<string, unknown>>(
    `UPDATE motion_videos SET checked_at = now() WHERE id = $1 AND status = 'running' AND operation IS NOT NULL
       AND (checked_at IS NULL OR checked_at < now() - make_interval(secs => $2)) RETURNING operation, page_id`,
    [id, minGapSec],
  );
  if (!lease) return getMotion(id);
  try {
    const status = await getVideoStatus(await model(lease.page_id as string), { operation: lease.operation as JSONValue });
    if (status.status === "pending") return getMotion(id);
    if (status.status === "error") {
      const message = friendlyMotionError((status as { error?: { message?: string } }).error?.message ?? "unknown error");
      await q(`UPDATE motion_videos SET status = 'failed', error = $2, finished_at = now() WHERE id = $1 AND status = 'running'`, [id, message]);
      return getMotion(id);
    }
    const video = status.videos[0];
    let bytes: Uint8Array;
    if (video?.type === "url") {
      const res = await fetch(video.url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Downloading the video failed (${res.status}).`);
      bytes = new Uint8Array(await res.arrayBuffer());
    } else if (video?.type === "base64") bytes = Buffer.from(video.data, "base64");
    else if (video && "data" in video && video.data instanceof Uint8Array) bytes = video.data;
    else throw new Error("Kling finished but returned no video.");
    const key = `motion/${id}/result-${crypto.randomBytes(6).toString("hex")}.mp4`;
    await putObject(key, bytes, "video/mp4");
    const stored = await one(
      `UPDATE motion_videos SET status = 'done', result_path = $2, result_bytes = $3, cost_usd = $4, finished_at = now() WHERE id = $1 AND status = 'running' RETURNING id`,
      [id, key, bytes.length, reportedCost(status.providerMetadata)],
    );
    if (!stored) await deleteBlobs([key]); // stopped meanwhile: keep nothing
  } catch (e) {
    // A network hiccup: leave it running and let the next check try again.
    console.warn(`Motion ${id} check failed:`, e instanceof Error ? e.message : e);
  }
  return getMotion(id);
}

/** Webhook: the job reached a terminal state. Returns false when the job or secret doesn't match. */
export async function jobForWebhook(id: string) {
  return one<{ page_id: string; job_id: string | null; webhook_secret: string | null; status: string }>("SELECT page_id, job_id, webhook_secret, status FROM motion_videos WHERE id = $1", [id]);
}

// ---- Stop, delete, save -------------------------------------------------------------------

/** Stops waiting for Kling. Kling has no cancel for this job, so it may still charge for what it made. */
export async function stop(id: string) {
  await q(`UPDATE motion_videos SET status = 'stopped', finished_at = now() WHERE id = $1 AND status IN ('running','draft')`, [id]);
  return getMotion(id);
}

/** Throws the result and clip away. Saved videos keep their file: it belongs to the upload now. */
export async function remove(id: string) {
  const r = await load(id);
  if (!r) return;
  if (r.status === "saved") throw new MotionError("This video is an upload now. Delete it from Uploads.", 409);
  if (r.status === "running") throw new MotionError("Stop the video first.", 409);
  await deleteBlobs([r.result_path as string | null, r.clip_path as string | null, r.picture_path as string | null]);
  await q(`UPDATE motion_videos SET status = 'deleted', result_path = NULL, clip_path = NULL, picture_path = NULL, finished_at = coalesce(finished_at, now()) WHERE id = $1`, [id]);
}

/** Turns a finished video into a normal upload (a batch) on the same Page, then the usual caption and posting flow applies. */
export async function save(id: string, userId: string) {
  const r = await load(id);
  if (!r) throw new MotionError("Motion video not found.", 404);
  if (r.status === "saved" && r.batch_id) return { batchId: r.batch_id as string };
  if (r.status !== "done" || !r.result_path) throw new MotionError("There's no finished video to save yet.", 409);
  const info = await blobInfo(r.result_path as string);
  if (!info) throw new MotionError("The finished video is missing from storage. Make it again.", 410);
  const b = await createBatch({
    title: (r.title as string) || `${(r.character_name as string) ?? "Motion"} · motion video`,
    format: r.format as "reel" | "video",
    durationSec: num(r.clip_sec),
    width: (r.clip_width as number) ?? null,
    height: (r.clip_height as number) ?? null,
    uploadedBy: userId,
  });
  const who = r.character_name ? ` ${r.character_name as string},` : "";
  const scene = (r.prompt as string).trim();
  await updateBatch(b.id, {
    pageId: r.page_id as string,
    videoPath: r.result_path as string,
    videoName: `${b.id}.mp4`,
    videoBytes: info.size,
    description: `AI-generated video:${who} moved with Kling motion control.${scene ? ` Scene: ${scene}` : ""}`,
    hashtags: ["#AIGenerated"],
  });
  await q(`UPDATE motion_videos SET status = 'saved', batch_id = $2 WHERE id = $1`, [id, b.id]);
  return { batchId: b.id };
}

/** Streams the finished video before it is saved (the Result column plays it). */
export async function resultPath(id: string) {
  return (await one<{ result_path: string | null }>("SELECT result_path FROM motion_videos WHERE id = $1", [id]))?.result_path ?? null;
}

// ---- Scheduled clean-up -------------------------------------------------------------------

/**
 * Daily: checks jobs still marked running, deletes clips 7 days after their attempt ended (they show real people),
 * drops drafts never started, and clears unsaved results after 30 days.
 */
export async function motionCleanup() {
  for (const r of await q<{ id: string; page_id: string }>(`SELECT id, page_id FROM motion_videos WHERE status = 'running' LIMIT 20`)) await inPageWorkspace(r.page_id, () => refresh(r.id, 0));
  await q(`UPDATE motion_videos SET status = 'failed', error = 'Kling didn''t finish within a day.', finished_at = now()
           WHERE status = 'running' AND started_at < now() - interval '1 day'`);
  // The clip and the copy of the picture sent with it go together.
  const clips = await q<{ id: string; clip_path: string | null; picture_path: string | null }>(
    `SELECT id, clip_path, picture_path FROM motion_videos WHERE (clip_path IS NOT NULL OR picture_path IS NOT NULL) AND (
       (status = 'draft' AND created_at < now() - interval '1 day') OR
       (status NOT IN ('draft','running') AND coalesce(finished_at, created_at) < now() - interval '7 days'))`,
  );
  await deleteBlobs(clips.flatMap((c) => [c.clip_path, c.picture_path]));
  if (clips.length) await q(`UPDATE motion_videos SET clip_path = NULL, picture_path = NULL WHERE id = ANY($1)`, [clips.map((c) => c.id)]);
  await q(`DELETE FROM motion_videos WHERE status = 'draft' AND created_at < now() - interval '1 day'`);
  const stale = await q<{ id: string; result_path: string }>(
    `SELECT id, result_path FROM motion_videos WHERE status IN ('done','stopped','failed') AND result_path IS NOT NULL AND finished_at < now() - interval '30 days'`,
  );
  await deleteBlobs(stale.map((s) => s.result_path));
  if (stale.length) await q(`UPDATE motion_videos SET status = 'deleted', result_path = NULL WHERE id = ANY($1)`, [stale.map((s) => s.id)]);
  return { clipsDeleted: clips.length, resultsCleared: stale.length };
}
