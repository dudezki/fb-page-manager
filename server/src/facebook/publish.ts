import { one, q } from "../db.js";
import { getBatch, updateBatch, type Batch } from "../batches/repository.js";
import { blobInfo, deleteBlobs, readAll, readBuffer, readRange, storedFileProblem } from "../batches/media.js";
import { GraphError, graphGet, graphPost, rawPost } from "./graph.js";
import { getPageToken } from "./pages.js";
import { inWorkspace } from "../workspace.js";
import { openWorkspaces } from "../youtube/access.js";
import { keepsFile, planFor, savePlan, youtubeNeedsFile, type YouTubeAsk } from "../youtube/plan.js";
import { openWorkspaces as openInstagram } from "../instagram/access.js";
import { instagramNeedsFile, keepsFile as instagramKeepsFile, planFor as instagramPlanFor, savePlan as saveInstagramPlan, type InstagramAsk } from "../instagram/plan.js";
import { MAX_AHEAD_MS, MIN_LEAD_MS } from "./scheduleWindow.js";

const VIDEO_MAX_AHEAD_MS = 180 * 24 * 3600_000;
const REELS_PER_DAY = 30;
const REEL_MAX_BYTES = 512 * 1024 ** 2; // Reels are ≤90 s; the file is held in memory for one request.
export const VIDEO_MAX_BYTES = 10 * 1024 ** 3; // App ceiling; Meta's v27 docs state no Page video size limit.
// A round of chunk transfers stops starting new chunks after this, leaving room in the 300 s function limit.
const ROUND_BUDGET_MS = Number(process.env.PUBLISH_ROUND_BUDGET_MS) || 150_000; // env override is for tests
const CHUNK_TIMEOUT_MS = 90_000;

export class PublishError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export function fullCaption(b: Pick<Batch, "caption" | "hashtags">) {
  return [b.caption.trim(), b.hashtags.join(" ")].filter(Boolean).join("\n\n");
}

/** What a person approved, for a movie posted by an AI app. */
export type ApprovedMovie = Pick<Batch, "pageId" | "format" | "videoPath" | "thumbPath" | "title" | "caption">;
const sameMovie = (b: Batch, a: ApprovedMovie) => (Object.keys(a) as (keyof ApprovedMovie)[]).every((k) => b[k] === a[k]);
export const MOVIE_CHANGED = "This movie was changed or posted after it was prepared. Prepare it again.";

/** Everything that can be checked before calling Facebook. */
export async function preflight(b: Batch, scheduledFor: string | null) {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const issue of b.issues) (issue.level === "error" ? errors : warnings).push(issue.message);
  if (!b.pageId) errors.push("Choose a Page.");
  else if (!(await getPageToken(b.pageId))) errors.push("This Page has no token. Connect it in Settings.");
  if (!b.caption.trim()) errors.push("Write or generate a caption first.");
  if (["uploading", "scheduled", "published"].includes(b.status)) errors.push(`This batch is already ${b.status}.`);
  if (b.status === "removed") errors.push("This movie was posted and later removed from Facebook. Upload it again as a new movie.");

  if (scheduledFor) {
    const t = Date.parse(scheduledFor);
    const ahead = t - Date.now();
    if (Number.isNaN(t)) errors.push("The scheduled time is not a valid date.");
    else if (ahead < MIN_LEAD_MS) errors.push("Schedule at least 11 minutes from now (Facebook needs more than 10).");
    else if (b.format === "reel" && ahead > MAX_AHEAD_MS) errors.push("Reels can be scheduled at most 29 days ahead.");
    else if (b.format === "video" && ahead > VIDEO_MAX_AHEAD_MS) errors.push("Videos can be scheduled at most 6 months ahead.");
  }

  if (b.format === "reel") {
    if (b.durationSec !== null && (b.durationSec < 3 || b.durationSec > 90)) {
      errors.push(`Reels must be 3 to 90 seconds; this video is ${Math.round(b.durationSec)} s. Post it as a regular Video instead.`);
    }
    if (b.videoBytes && b.videoBytes > REEL_MAX_BYTES) errors.push("This Reel file is over 512 MB. Export it smaller (a 90-second 1080p Reel is usually under 200 MB).");
    if (b.width && b.height) {
      if (Math.abs(b.width / b.height - 9 / 16) > 0.02) warnings.push(`Reels should be vertical 9:16; this video is ${b.width}×${b.height}. Facebook may reject it.`);
      if (b.width < 540 || b.height < 960) warnings.push("Reels need at least 540×960; 1080×1920 is recommended.");
    }
    if (b.pageId) {
      const r = await one<{ n: string }>(
        "SELECT count(*) AS n FROM batches WHERE page_id = $1 AND format = 'reel' AND submitted_at >= now() - interval '24 hours'",
        [b.pageId],
      );
      const n = Number(r?.n ?? 0);
      if (n >= REELS_PER_DAY) errors.push(`Facebook allows ${REELS_PER_DAY} API-published Reels per Page in 24 hours; this Page has used ${n}.`);
    }
  }
  if (b.videoBytes && b.videoBytes > VIDEO_MAX_BYTES) errors.push("This video is over the app's 10 GB limit.");
  return { errors, warnings };
}

async function setThumbnail(videoId: string, b: Batch, token: string) {
  if (!b.thumbPath) return;
  const form = new FormData();
  form.set("source", await readAll(b.thumbPath), b.thumbName ?? "thumbnail.jpg");
  form.set("is_preferred", "true");
  await graphPost(`${videoId}/thumbnails`, token, form);
}

async function publishReel(b: Batch, token: string, scheduledFor: string | null, warnings: string[]) {
  const start = await graphPost<{ video_id: string; upload_url: string }>(`${b.pageId}/video_reels`, token, { upload_phase: "start" });
  await updateBatch(b.id, { fbVideoId: start.video_id });

  const video = await readBuffer(b.videoPath!); // single copy in memory; Reels are capped at 512 MB below
  await rawPost(start.upload_url, token, { offset: "0", file_size: String(video.byteLength) }, video, 10 * 60_000);

  // Custom covers for Reels go through the video thumbnails edge (linked from Meta's Reels guide; step order undocumented).
  let thumbDone = false;
  try {
    await setThumbnail(start.video_id, b, token);
    thumbDone = true;
  } catch {
    /* retried after finish */
  }

  await graphPost(`${b.pageId}/video_reels`, token, {
    upload_phase: "finish",
    video_id: start.video_id,
    video_state: scheduledFor ? "SCHEDULED" : "PUBLISHED",
    scheduled_publish_time: scheduledFor ? Math.floor(Date.parse(scheduledFor) / 1000) : undefined,
    title: b.title,
    description: fullCaption(b),
  });

  if (!thumbDone && b.thumbPath) {
    try {
      await setThumbnail(start.video_id, b, token);
    } catch (error) {
      warnings.push(`Posted, but Facebook did not accept the custom cover: ${error instanceof GraphError ? error.friendly : String(error)}`);
    }
  }
  return start.video_id;
}

/** Permalink is optional; Facebook may not have it yet. */
async function permalinkFor(videoId: string, token: string) {
  try {
    const info = await graphGet<{ permalink_url?: string }>(videoId, token, { fields: "permalink_url" });
    if (info.permalink_url) return info.permalink_url.startsWith("http") ? info.permalink_url : `https://www.facebook.com${info.permalink_url}`;
  } catch {
    /* ignore */
  }
  return null;
}

const failMessage = (error: unknown) => (error instanceof GraphError ? error.friendly : error instanceof Error ? error.message : String(error));

async function failUpload(batchId: string, error: unknown, warnings: string[]) {
  await q("UPDATE batches SET upload_session_id = NULL, upload_from = NULL, upload_to = NULL, upload_lease_until = NULL WHERE id = $1", [batchId]);
  return updateBatch(batchId, { status: "failed", error: failMessage(error), warnings });
}

/**
 * Regular video, resumable: opens a Facebook upload session, then sends chunks in rounds.
 * Each round fits inside one function call; progress is saved after every chunk, so the browser
 * (or a reload) calls continueUpload() until the last chunk is in and the post is finished.
 */
async function startVideo(b: Batch, token: string) {
  const start = await graphPost<{ upload_session_id: string; video_id: string; start_offset: string; end_offset: string }>(`${b.pageId}/videos`, token, {
    upload_phase: "start",
    file_size: b.videoBytes!,
  });
  await q("UPDATE batches SET fb_video_id = $2, upload_session_id = $3, upload_from = $4, upload_to = $5, updated_at = now() WHERE id = $1", [
    b.id,
    start.video_id,
    start.upload_session_id,
    Number(start.start_offset),
    Number(start.end_offset),
  ]);
}

/** One round: transfer chunks until done or out of time, then finish if done. Caller holds the lease. */
async function videoRound(batchId: string, startedAt: number): Promise<Batch> {
  const row = await one<{ upload_session_id: string; upload_from: string; upload_to: string }>(
    "SELECT upload_session_id, upload_from, upload_to FROM batches WHERE id = $1",
    [batchId],
  );
  const b = (await getBatch(batchId))!;
  const warnings = [...b.warnings];
  if (!row?.upload_session_id) return failUpload(batchId, new Error("The upload session was lost. Retry publishing."), warnings);
  const token = await getPageToken(b.pageId!);
  if (!token) return failUpload(batchId, new Error("This Page has no token. Connect it in Settings, then retry."), warnings);

  let from = Number(row.upload_from);
  let to = Number(row.upload_to);
  try {
    while (from < to) {
      if (Date.now() - startedAt > ROUND_BUDGET_MS) {
        await q("UPDATE batches SET upload_lease_until = NULL, updated_at = now() WHERE id = $1", [batchId]);
        return (await getBatch(batchId))!;
      }
      const chunk = await readRange(b.videoPath!, from, to - 1);
      const form = new FormData();
      form.set("upload_phase", "transfer");
      form.set("upload_session_id", row.upload_session_id);
      form.set("start_offset", String(from));
      form.set("video_file_chunk", chunk, "chunk.mp4");
      const r = await graphPost<{ start_offset: string; end_offset: string }>(`${b.pageId}/videos`, token, form, CHUNK_TIMEOUT_MS);
      from = Number(r.start_offset);
      to = Number(r.end_offset);
      await q("UPDATE batches SET upload_from = $2, upload_to = $3, upload_lease_until = now() + interval '4 minutes', updated_at = now() WHERE id = $1", [
        batchId,
        from,
        to,
      ]);
    }

    const scheduledFor = b.scheduledFor;
    await graphPost(`${b.pageId}/videos`, token, {
      upload_phase: "finish",
      upload_session_id: row.upload_session_id,
      title: b.title,
      description: fullCaption(b),
      published: scheduledFor ? false : undefined,
      scheduled_publish_time: scheduledFor ? Math.floor(Date.parse(scheduledFor) / 1000) : undefined,
    });
  } catch (error) {
    return failUpload(batchId, error, warnings);
  }

  const videoId = b.fbVideoId!;
  if (b.thumbPath) {
    try {
      await setThumbnail(videoId, b, token);
    } catch (error) {
      warnings.push(`Posted, but Facebook did not accept the custom thumbnail: ${failMessage(error)}`);
    }
  }
  await q("UPDATE batches SET upload_session_id = NULL, upload_from = NULL, upload_to = NULL, upload_lease_until = NULL WHERE id = $1", [batchId]);
  const done = await updateBatch(batchId, {
    status: b.scheduledFor ? "scheduled" : "published",
    fbPermalink: await permalinkFor(videoId, token),
    warnings,
    error: null,
  });
  return releaseVideo(done);
}

/**
 * Facebook now holds the video, so the stored copy is deleted to save storage. The movie keeps its
 * Facebook video id and permalink (the link to the real post) plus the file's name, size and length.
 * The thumbnail stays; it is small and the app's lists show it. A failed delete keeps the file and the
 * path, so nothing points at a missing file. It stays while its YouTube or Instagram copy needs it,
 * and for 7 days on a Page with a YouTube channel or an Instagram account, in case the person sends it there later.
 */
export async function releaseVideo(batch: Batch): Promise<Batch> {
  if (!batch.videoPath || !["published", "scheduled", "removed"].includes(batch.status)) return batch;
  if ((await youtubeNeedsFile(batch.id)) || (await instagramNeedsFile(batch.id))) return batch;
  try {
    await deleteBlobs([batch.videoPath], { throwOnError: true });
  } catch (error) {
    console.warn(`Could not delete the posted video for ${batch.id}: ${failMessage(error)}`);
    return batch;
  }
  await q("UPDATE batches SET video_path = NULL, video_removed_at = now() WHERE id = $1 AND video_path = $2", [batch.id, batch.videoPath]);
  return (await getBatch(batch.id)) ?? batch;
}

/** Clears stored copies of videos that are already on Facebook (posted before auto-delete, or a delete that failed). Runs from the daily job. */
export async function releasePostedVideos(limit = 50) {
  const rows = await q<{ id: string; workspace_id: string }>(
    `SELECT id, workspace_id FROM batches b WHERE status IN ('published','scheduled','removed') AND video_path IS NOT NULL AND fb_video_id IS NOT NULL AND NOT ${keepsFile("$2")} AND NOT ${instagramKeepsFile("$3")} ORDER BY updated_at LIMIT $1`,
    [limit, openWorkspaces(), openInstagram()],
  );
  let removed = 0;
  for (const { id, workspace_id } of rows) {
    await inWorkspace(workspace_id, async () => {
      const b = await getBatch(id);
      if (b && (await releaseVideo(b)).videoRemovedAt) removed++;
    });
  }
  return removed;
}

/** Runs the next round of a regular-video upload, unless another round holds the lease (then returns the batch as is). */
export async function continueUpload(batchId: string): Promise<Batch> {
  const startedAt = Date.now();
  if (!(await getBatch(batchId))) throw new PublishError("Batch not found.", 404);
  const claimed = await q(
    `UPDATE batches SET upload_lease_until = now() + interval '4 minutes', updated_at = now()
     WHERE id = $1 AND status = 'uploading' AND format = 'video' AND upload_session_id IS NOT NULL
       AND (upload_lease_until IS NULL OR upload_lease_until < now()) RETURNING id`,
    [batchId],
  );
  if (!claimed.length) return (await getBatch(batchId))!;
  return videoRound(batchId, startedAt);
}

/**
 * Starts posting. Reels upload and post within this request. Regular videos open a resumable
 * session and send the first round; the browser calls continueUpload() for the rest.
 * A conditional status update guarantees only one upload per batch at a time.
 * With `approved`, it posts only if the movie is still exactly what a person said yes to.
 * `youtube` is its copy for the Page's channel, as the person approved it (youtube/plan.ts); without it nothing goes there.
 * `instagram` is the same for the Page's Instagram account (instagram/plan.ts).
 */
export async function publish(batchId: string, scheduledFor: string | null, approved?: ApprovedMovie, youtube: YouTubeAsk | null = null, instagram: InstagramAsk | null = null): Promise<Batch> {
  const startedAt = Date.now();
  const b = await getBatch(batchId);
  if (!b) throw new PublishError("Batch not found.", 404);
  if (approved && !sameMovie(b, approved)) throw new PublishError(MOVIE_CHANGED, 409);
  const { errors, warnings } = await preflight(b, scheduledFor);
  if (errors.length) throw new PublishError(errors.join(" "));
  // Upload links outlive the check made when a file was attached, so look at the stored files again before posting.
  const changed = [
    b.videoPath ? storedFileProblem("video", await blobInfo(b.videoPath), b.videoBytes) : null,
    b.thumbPath ? storedFileProblem("thumbnail", await blobInfo(b.thumbPath)) : null,
  ].filter((p): p is string => !!p);
  if (changed.length) throw new PublishError(changed.join(" "));

  const copy = await planFor(b, youtube);
  const reel = await instagramPlanFor(b, instagram);

  const claimed = await q(
    `UPDATE batches SET status = 'uploading', error = NULL, warnings = $2, scheduled_for = $3, submitted_at = now(), updated_at = now(),
       upload_session_id = NULL, upload_from = NULL, upload_to = NULL, upload_lease_until = now() + interval '4 minutes'
     WHERE id = $1 AND status NOT IN ('uploading','scheduled','published')
       AND ($4::jsonb IS NULL OR (page_id = $4->>'pageId' AND format = $4->>'format' AND video_path = $4->>'videoPath' AND thumb_path IS NOT DISTINCT FROM $4->>'thumbPath' AND title = $4->>'title' AND caption = $4->>'caption'))
     RETURNING id`,
    [batchId, JSON.stringify(warnings), scheduledFor, approved ? JSON.stringify(approved) : null],
  );
  if (!claimed.length) throw new PublishError(approved ? MOVIE_CHANGED : "This batch is already being posted.", 409);

  const token = (await getPageToken(b.pageId!))!;
  try {
    await savePlan(b, copy, scheduledFor);
    await saveInstagramPlan(b, reel, scheduledFor);
  } catch (error) {
    return failUpload(batchId, error, warnings);
  }
  if (b.format === "video") {
    try {
      await startVideo(b, token);
    } catch (error) {
      return failUpload(batchId, error, warnings);
    }
    return videoRound(batchId, startedAt);
  }
  try {
    const videoId = await publishReel(b, token, scheduledFor, warnings);
    const done = await updateBatch(batchId, {
      status: scheduledFor ? "scheduled" : "published",
      fbVideoId: videoId,
      fbPermalink: await permalinkFor(videoId, token),
      warnings,
      error: null,
    });
    return await releaseVideo(done);
  } catch (error) {
    return failUpload(batchId, error, warnings);
  }
}

/** An upload cut off by a timeout or crash is marked failed so it can be retried. */
export async function recoverStuckUploads() {
  await q(
    `UPDATE batches SET status = 'failed', error = 'The upload stopped before finishing (the page was closed or the connection dropped). Check the Page on Facebook before retrying.',
       upload_session_id = NULL, upload_from = NULL, upload_to = NULL, upload_lease_until = NULL
     WHERE status = 'uploading' AND updated_at < now() - interval '20 minutes'`,
  );
}

// ---- Facebook processing status ---------------------------------------------------------

export interface FacebookStatus {
  /** ready: playable on Facebook; processing: still encoding; error: Facebook failed or blocked it; missing: no longer on Facebook. */
  state: "ready" | "processing" | "error" | "missing" | "unknown";
  /** Processing percent (0-100) while Facebook encodes the video. */
  progress: number | null;
  /** Facebook's own reason, when it gives one. */
  message: string | null;
  permalink: string | null;
}

type Phase = { status?: string; errors?: { message?: string }[] };
interface VideoStatusReply {
  status?: {
    video_status?: string;
    processing_progress?: number;
    // Not in Meta's VideoStatus reference; read only when Facebook returns them.
    uploading_phase?: Phase;
    processing_phase?: Phase;
    publishing_phase?: Phase;
    copyright_check_status?: { status?: string; matches_found?: boolean };
  };
  permalink_url?: string;
}

/**
 * What Facebook says about a posted movie's video. Facebook accepts the upload first and encodes it
 * afterwards, which can take a long time for a long movie or fail later, so "published" in the app
 * only means Facebook has the file. Read-only; a missing permalink is filled in when Facebook has one.
 */
export async function facebookStatus(b: Batch): Promise<FacebookStatus> {
  const unknown = (message: string): FacebookStatus => ({ state: "unknown", progress: null, message, permalink: b.fbPermalink });
  if (!b.fbVideoId || !b.pageId) return unknown("This movie has not been sent to Facebook.");
  const token = await getPageToken(b.pageId);
  if (!token) return unknown("This Page has no token. Connect it in Settings.");
  let r: VideoStatusReply;
  try {
    r = await graphGet<VideoStatusReply>(b.fbVideoId, token, { fields: "status,permalink_url" });
  } catch (error) {
    console.info(JSON.stringify({ event: "facebook_status_error", batch: b.id, videoId: b.fbVideoId, error: failMessage(error), code: error instanceof GraphError ? error.code : null }));
    if (error instanceof GraphError && error.isMissing) {
      return { state: "missing", progress: null, message: "Facebook no longer has this video. It may have been deleted or removed.", permalink: null };
    }
    return unknown(`Couldn't reach Facebook: ${failMessage(error)}`);
  }
  const s = r.status ?? {};
  // Facebook's own words, for diagnosing posts that never appear (no tokens or captions logged).
  console.info(JSON.stringify({ event: "facebook_status", batch: b.id, appStatus: b.status, scheduledFor: b.scheduledFor, videoId: b.fbVideoId, status: s, hasPermalink: !!r.permalink_url }));
  const phases = [s.uploading_phase, s.processing_phase, s.publishing_phase];
  const phaseError = phases.flatMap((p) => p?.errors ?? []).find((e) => e?.message)?.message ?? null;
  const blocked = s.copyright_check_status?.status === "error" || s.copyright_check_status?.matches_found === true;
  const permalink = r.permalink_url ? (r.permalink_url.startsWith("http") ? r.permalink_url : `https://www.facebook.com${r.permalink_url}`) : b.fbPermalink;
  if (permalink && permalink !== b.fbPermalink) await updateBatch(b.id, { fbPermalink: permalink });

  const raw = s.video_status;
  const state: FacebookStatus["state"] = raw === "ready" ? "ready" : raw === "processing" ? "processing" : raw === "error" ? "error" : phaseError ? "error" : "unknown";
  const message =
    state === "error"
      ? (phaseError ?? "Facebook couldn't process this video.")
      : blocked
        ? "Facebook found copyright matches in this video. Check the Page's Rights Manager or support inbox."
        : state === "unknown"
          ? "Facebook didn't report a status for this video."
          : null;
  const progress = typeof s.processing_progress === "number" ? Math.max(0, Math.min(100, s.processing_progress)) : null;
  return { state, progress: state === "processing" ? progress : null, message, permalink };
}
