import type { PoolClient } from "pg";
import { abortMultipart, blobInfo, completeMultipart, MAX_VIDEO_BYTES, newKey, signedPut, SINGLE_PUT_MAX, startMultipart, storageReady, storedFileProblem, VIDEO_TYPES } from "../batches/media.js";
import { getBatch, type Batch } from "../batches/repository.js";
import { one, q, tx } from "../db.js";
import { MAX_AHEAD_MS, MIN_LEAD_MS } from "../facebook/scheduleWindow.js";
import { ThumbError } from "../facebook/thumbnails.js";
import { currentUserId } from "../spend/context.js";
import { currentWorkspace } from "../workspace.js";
import { mustBeOpen, youtubeOpen } from "./access.js";
import { accessFor, getTwin } from "./channels.js";
import { facebookFile } from "./facebookFile.js";
import { GoogleError, setThumbnail, YouTubeError } from "./google.js";
import { channelFor, getCopy, KEEP_DAYS, MAY_SEND_AFRESH, OLD_PLAN, waitingOriginal, type YouTubeAsk, type YouTubeCopy, type YouTubeStatus } from "./plan.js";

/**
 * "Post to YouTube" for a video that is already on Facebook, posted here or not. One video at a time, each with its own
 * yes. upload.ts sends it like any other. Its file: the original while it is kept, Facebook's copy, or the original
 * uploaded again for this alone.
 */
export interface Posted {
  pageId: string;
  videoId: string;
}
export type Source = "stored" | "facebook" | "upload";

export async function movieOf({ pageId, videoId }: Posted): Promise<Batch | null> {
  const b = await one<{ id: string }>("SELECT id FROM batches WHERE page_id = $1 AND fb_video_id = $2 AND workspace_id = $3 LIMIT 1", [pageId, videoId, currentWorkspace()]);
  return b ? getBatch(b.id) : null;
}
const NOT_POSTED: Partial<Record<Batch["status"], string>> = {
  removed: "Facebook no longer has this video.",
  scheduled: "This video isn't live on Facebook yet.",
};

/** What the video's page shows. Asks nothing of Facebook, so it can be read each time. */
export async function laterState(v: Posted) {
  const [copy, movie, twin] = await Promise.all([getCopy(v), movieOf(v), getTwin(v.pageId)]);
  const original = movie ? await waitingOriginal(movie.id) : null;
  return {
    copy,
    channel: twin && youtubeOpen() ? { title: twin.title, needsReconnect: twin.needsReconnect } : null,
    original: original ? { bytes: Number(original.bytes), until: original.until.toISOString() } : null,
    canSend: (!copy || copy.canSend) && (!movie || movie.status === "published"),
  };
}

/** How big Facebook's copy is, or null when Facebook gives no file for this video. */
export async function facebookCopy(v: Posted): Promise<{ bytes: number } | null> {
  try {
    return { bytes: (await facebookFile(v.pageId, v.videoId)).bytes };
  } catch (e) {
    if (e instanceof ThumbError && e.status === 404) return null;
    throw e;
  }
}

/** Which of a Page's videos are on YouTube, or on their way. */
export async function copiesOn(pageId: string): Promise<Record<string, { status: YouTubeStatus; progress: number | null; url: string | null }>> {
  const rows = await q<{ video: string; status: YouTubeStatus; total: string | null; sent: string; youtube_id: string | null }>(
    `SELECT COALESCE(u.fb_video_id, b.fb_video_id) AS video, u.status, u.bytes_total AS total, u.bytes_sent AS sent, u.youtube_id
     FROM youtube_uploads u LEFT JOIN batches b ON b.id = u.batch_id
     WHERE u.workspace_id = $1 AND COALESCE(u.page_id, b.page_id) = $2 AND COALESCE(u.fb_video_id, b.fb_video_id) IS NOT NULL AND u.status <> 'cancelled'`,
    [currentWorkspace(), pageId],
  );
  return Object.fromEntries(
    rows.map((r) => [
      r.video,
      { status: r.status, progress: r.status === "uploading" && Number(r.total) > 0 ? Math.min(1, Number(r.sent) / Number(r.total)) : null, url: r.youtube_id ? `https://www.youtube.com/watch?v=${encodeURIComponent(r.youtube_id)}` : null },
    ]),
  );
}

/** What goes to YouTube right now in this workspace, and what ended in the last minutes. Leaves out what waits for the person or for tomorrow. */
export async function uploadsNow() {
  if (!youtubeOpen()) return [];
  const rows = await q<{ id: string; title: string; status: YouTubeStatus; total: string | null; sent: string; youtube_id: string | null; error: string | null; page_id: string | null; video_id: string | null; batch_id: string | null }>(
    `SELECT u.id, u.title, u.status, u.bytes_total AS total, u.bytes_sent AS sent, u.youtube_id, u.error, u.batch_id, COALESCE(u.page_id, b.page_id) AS page_id, COALESCE(u.fb_video_id, b.fb_video_id) AS video_id
     FROM youtube_uploads u JOIN youtube_channels c ON c.id = u.channel_ref LEFT JOIN batches b ON b.id = u.batch_id
     WHERE u.workspace_id = $1 AND (
       (u.status IN ('waiting','queued','uploading','processing') AND u.note IS NULL AND u.keep_until > now() AND c.refresh_token_enc IS NOT NULL AND (u.batch_id IS NULL OR u.alone OR b.status IN ('published','scheduled')))
       OR (u.status IN ('done','failed','refused') AND u.updated_at > now() - interval '15 minutes'))
     ORDER BY u.keep_until DESC, u.id LIMIT 50`, // set once, when it was approved: the newest first
    [currentWorkspace()],
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    progress: r.status === "uploading" && Number(r.total) > 0 ? Math.min(1, Number(r.sent) / Number(r.total)) : null,
    url: r.youtube_id ? `https://www.youtube.com/watch?v=${encodeURIComponent(r.youtube_id)}` : null,
    error: r.error,
    bytes: Number(r.total ?? 0),
    pageId: r.page_id,
    videoId: r.video_id,
    batchId: r.batch_id,
  }));
}

/** Why YouTube kept its old thumbnail, in words the person can act on. */
export function thumbnailRefusal(e: GoogleError): YouTubeError {
  if (e.lostAccess) return new YouTubeError("YouTube is disconnected.", 409);
  if (e.outOfQuota) return new YouTubeError("The app's YouTube allowance for today is used up. Try again tomorrow.", 409);
  if (e.status === 429 || e.reason === "uploadRateLimitExceeded") return new YouTubeError("YouTube takes no more thumbnails from this channel for now. Try again later.", 409);
  if (e.status === 404) return new YouTubeError("The video is no longer on YouTube.", 409);
  if (e.status === 403) return new YouTubeError("YouTube needs this channel's phone verified.", 409);
  if (e.passing) return new YouTubeError("YouTube didn't answer. Try again.", 502);
  return new YouTubeError("YouTube didn't take this picture.", 409);
}

/** Puts a picture on the YouTube copy of a video. The video itself has to be up there and processed. */
export async function thumbnailOnYouTube(v: Posted, jpeg: Buffer): Promise<void> {
  mustBeOpen();
  if (jpeg.length < 4 || jpeg.readUIntBE(0, 3) !== 0xffd8ff) throw new YouTubeError("That isn't a JPEG picture.", 400);
  const copy = await one<{ id: string; status: YouTubeStatus; youtube_id: string | null; channel_ref: string }>(
    `SELECT u.id, u.status, u.youtube_id, u.channel_ref FROM youtube_uploads u LEFT JOIN batches b ON b.id = u.batch_id
     WHERE u.workspace_id = $1 AND COALESCE(u.page_id, b.page_id) = $2 AND COALESCE(u.fb_video_id, b.fb_video_id) = $3
     ORDER BY u.status = 'done' DESC LIMIT 1`,
    [currentWorkspace(), v.pageId, v.videoId],
  );
  if (!copy || copy.status !== "done" || !copy.youtube_id) throw new YouTubeError("This video isn't on YouTube yet.", 409);
  try {
    await setThumbnail(await accessFor(copy.channel_ref), copy.youtube_id, new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }));
  } catch (e) {
    throw e instanceof GoogleError ? thumbnailRefusal(e) : e;
  }
  // A note there only says why YouTube has no thumbnail of its own.
  await q("UPDATE youtube_uploads SET note = NULL WHERE id = $1 AND status = 'done'", [copy.id]);
}

/** Where the bytes come from, checked before the person's yes is written down. */
async function fileFor(v: Posted, movie: Batch | null, source: Source, path: string | undefined): Promise<{ bytes: number; path: string | null; fingerprint: string | null }> {
  if (source === "facebook") {
    try {
      const f = await facebookFile(v.pageId, v.videoId);
      return { ...f, path: null };
    } catch (e) {
      if (e instanceof ThumbError && e.status === 404) throw new YouTubeError("Facebook doesn't offer this video's file. Choose the original instead.", 409);
      throw e;
    }
  }
  if (source === "stored") {
    if (!movie?.videoPath || !(await waitingOriginal(movie.id))) throw new YouTubeError("The original was already deleted here. Send Facebook's copy, or choose the original again.", 409);
    const problem = storedFileProblem("video", await blobInfo(movie.videoPath), movie.videoBytes);
    if (problem) throw new YouTubeError(problem, 409);
    return { bytes: movie.videoBytes!, path: null, fingerprint: null };
  }
  if (!path || !(await ownFile(v, path))) throw new YouTubeError("Choose the original video first.", 400);
  const info = await blobInfo(path);
  const problem = storedFileProblem("video", info);
  if (problem) throw new YouTubeError(problem, 400);
  return { bytes: info!.size, path, fingerprint: null };
}

/**
 * The time a video sent later goes public, checked (Figma 106). YouTube does the timing: the video goes up right away
 * as private, and YouTube turns it public then. The same window as scheduling anywhere else here, so there is one rule.
 */
export function publicAt(publishAt: string | undefined): Date | null {
  if (!publishAt) return null;
  const at = new Date(publishAt);
  const ahead = at.getTime() - Date.now();
  if (!Number.isFinite(ahead)) throw new YouTubeError("Pick a date and time.", 400);
  if (ahead < MIN_LEAD_MS) throw new YouTubeError("Pick a time at least 11 minutes from now.", 400);
  if (ahead > MAX_AHEAD_MS) throw new YouTubeError("Pick a time within the next 29 days.", 400);
  return at;
}

/** `thumb`: a stored picture for YouTube instead of the movie's own thumbnail. It belongs to the upload from here on. */
export async function sendLater(v: Posted, ask: YouTubeAsk, source: Source, path?: string, publishAt?: string, thumb?: string): Promise<YouTubeCopy> {
  mustBeOpen(409);
  const at = publicAt(publishAt);
  const [ref, movie] = [await channelFor(v.pageId, ask), await movieOf(v)];
  if (movie && movie.status !== "published") throw new YouTubeError(NOT_POSTED[movie.status] ?? "This video isn't on Facebook yet.", 409);
  const file = await fileFor(v, movie, source, path);
  await tx(async (c) => {
    // One that ended without a video on YouTube makes room for this one; any other stays.
    await c.query(`DELETE FROM youtube_uploads u WHERE u.workspace_id = $1 AND ((u.page_id = $2 AND u.fb_video_id = $3) OR u.batch_id = $4) AND ${MAY_SEND_AFRESH}`, [currentWorkspace(), v.pageId, v.videoId, movie?.id ?? null]);
    const { rowCount } = await c.query(
      `INSERT INTO youtube_uploads (workspace_id, channel_ref, batch_id, page_id, fb_video_id, source, file_path, fingerprint, notify, title, description, visibility, made_for_kids, synthetic_media, approved_by, status, bytes_total, tags, publish_at, thumb_path, uncapped, keep_until)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, $9, $10, $11, $12, $13, $14, 'queued', $15, $16, $17, $18, $19, now() + ${KEEP_DAYS} * interval '1 day') ON CONFLICT DO NOTHING`,
      // Only a public video can have a time: YouTube turns a scheduled one public by itself.
      [currentWorkspace(), ref, movie?.id ?? null, v.pageId, v.videoId, source, file.path, file.fingerprint, ask.title, ask.description, at ? "public" : ask.visibility, ask.madeForKids, ask.syntheticMedia, currentUserId(), file.bytes, ask.tags, at, thumb ?? null, !!ask.uncapped],
    );
    if (!rowCount) throw new YouTubeError("This video is already on YouTube, or on its way. Reload the page.", 409);
    if (file.path) {
      const used = await c.query("UPDATE youtube_files SET used_at = now(), multipart_id = NULL WHERE path = $1 AND used_at IS NULL", [file.path]);
      if (!used.rowCount) throw new YouTubeError("Choose the original video again.", 409);
    }
    if (thumb) await keepThumb(c, thumb, v.pageId, v.videoId);
  });
  return (await getCopy(v))!;
}

/** Lists it as in use, so sweepFiles() deletes it once its upload is over. */
const keepThumb = (c: PoolClient, path: string, pageId: string, videoId: string | null) =>
  c.query("INSERT INTO youtube_files (path, workspace_id, page_id, fb_video_id, used_at) VALUES ($1, $2, $3, $4, now())", [path, currentWorkspace(), pageId, videoId]);

/**
 * A movie from Uploads that goes to YouTube without a post on Facebook. upload.ts sends it like any other, with the
 * movie's own thumbnail. The movie stays in Uploads, so it can still be posted on the Page later. `file`: the one approved.
 * `thumb`: as in sendLater; the movie keeps its own.
 */
export async function sendAlone(pageId: string, movieId: string, file: string, ask: YouTubeAsk, publishAt?: string, thumb?: string): Promise<YouTubeCopy> {
  mustBeOpen(409);
  const at = publicAt(publishAt);
  const ref = await channelFor(pageId, ask);
  const movie = await getBatch(movieId);
  const changed = () => new YouTubeError("This movie was changed or posted after it was prepared. Prepare it again.", 409);
  if (!movie || movie.videoPath !== file) throw changed();
  const problem = storedFileProblem("video", await blobInfo(file), movie.videoBytes);
  if (problem) throw new YouTubeError(problem, 409);
  await tx(async (c) => {
    // Held until the upload is written down, so nobody posts or changes the movie in between.
    const held = await c.query(
      `UPDATE batches SET page_id = $3 WHERE id = $1 AND workspace_id = $2 AND (page_id IS NULL OR page_id = $3) AND video_path = $4 AND status NOT IN ('uploading','scheduled','published','removed') RETURNING id`,
      [movieId, currentWorkspace(), pageId, file],
    );
    if (!held.rowCount) throw changed();
    await c.query(`DELETE FROM youtube_uploads u WHERE u.workspace_id = $1 AND u.batch_id = $2 AND ${OLD_PLAN}`, [currentWorkspace(), movieId]);
    const { rowCount } = await c.query(
      `INSERT INTO youtube_uploads (workspace_id, channel_ref, batch_id, page_id, alone, file_path, title, description, visibility, made_for_kids, synthetic_media, approved_by, status, bytes_total, tags, publish_at, thumb_path, uncapped, keep_until)
       VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8, $9, $10, $11, 'queued', $12, $13, $14, $15, $16, now() + ${KEEP_DAYS} * interval '1 day') ON CONFLICT DO NOTHING`,
      [currentWorkspace(), ref, movieId, pageId, file, ask.title, ask.description, at ? "public" : ask.visibility, ask.madeForKids, ask.syntheticMedia, currentUserId(), movie.videoBytes, ask.tags, at, thumb ?? null, !!ask.uncapped],
    );
    if (!rowCount) throw new YouTubeError("This movie is already on YouTube, or on its way.", 409);
    if (thumb) await keepThumb(c, thumb, pageId, null);
  });
  return (await getCopy(movieId))!;
}

// ---- The original, uploaded again -----------------------------------------------------------------

const ownFile = (v: Posted, path: string) =>
  one<{ multipart_id: string | null }>("SELECT multipart_id FROM youtube_files WHERE path = $1 AND workspace_id = $2 AND page_id = $3 AND fb_video_id = $4 AND used_at IS NULL", [path, currentWorkspace(), v.pageId, v.videoId]);

/** Links for the browser to send the file straight to private storage. Unused after a day, it is deleted. */
export async function startFile(v: Posted, f: { name: string; size: number; contentType: string }) {
  mustBeOpen(409);
  if (!(await getTwin(v.pageId))) throw new YouTubeError("This Page has no YouTube channel.", 409);
  if (!storageReady()) throw new YouTubeError("File storage is not set up yet.", 503);
  if (!VIDEO_TYPES.includes(f.contentType)) throw new YouTubeError("Upload an MP4 video.", 400);
  if (f.size > MAX_VIDEO_BYTES) throw new YouTubeError("That file is too large (limit 10 GB).", 413);
  const key = newKey("", f.name, `youtube/${v.pageId}/`);
  const parts = f.size > SINGLE_PUT_MAX ? await startMultipart(key, f.contentType, f.size) : null;
  await q("INSERT INTO youtube_files (path, workspace_id, page_id, fb_video_id, multipart_id) VALUES ($1, $2, $3, $4, $5)", [key, currentWorkspace(), v.pageId, v.videoId, parts?.uploadId ?? null]);
  return parts ? { mode: "multipart" as const, key, ...parts } : { mode: "single" as const, key, url: await signedPut(key) };
}
export async function finishFile(v: Posted, key: string, parts: { partNumber: number; etag: string }[]) {
  const f = await ownFile(v, key);
  if (!f?.multipart_id) throw new YouTubeError("That upload is no longer open. Choose the file again.", 409);
  await completeMultipart(key, f.multipart_id, parts);
  await q("UPDATE youtube_files SET multipart_id = NULL WHERE path = $1", [key]);
}
/** The person stopped it, or chose another file: the next clean-up deletes what arrived. */
export async function dropFile(v: Posted, key: string) {
  const f = await ownFile(v, key);
  if (!f) return;
  if (f.multipart_id) await abortMultipart(key, f.multipart_id);
  await q("UPDATE youtube_files SET used_at = now(), multipart_id = NULL WHERE path = $1 AND used_at IS NULL", [key]);
}
