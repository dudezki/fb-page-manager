import { abortMultipart, blobInfo, completeMultipart, newKey, signedPut, SINGLE_PUT_MAX, startMultipart, storageReady, storedFileProblem, VIDEO_TYPES } from "../batches/media.js";
import { getBatch, type Batch } from "../batches/repository.js";
import { one, q, tx } from "../db.js";
import { ThumbError, tokenFor, videoOnPage } from "../facebook/thumbnails.js";
import { currentUserId } from "../spend/context.js";
import { currentWorkspace } from "../workspace.js";
import { facebookFile } from "../youtube/facebookFile.js";
import { InstagramError, instagramOpen, mustBeOpen } from "./access.js";
import { getAccount } from "./account.js";
import { chosenTime } from "./schedule.js";
import { accountFor, getCopy, KEEP_DAYS, MAX_BYTES, MAY_SEND_AFRESH, unfitLater, waitingOriginal, type InstagramAsk, type InstagramCopy, type InstagramStatus } from "./plan.js";

/**
 * "Post to Instagram" for a video that is already on Facebook, posted here or not. One video at a time, each with its own
 * yes, now or at a time they choose (schedule.ts). post.ts sends it like any other. Its file: the original while it is kept, Facebook's copy, or the original
 * uploaded again for this alone.
 */
export interface Posted {
  pageId: string;
  videoId: string;
}
export type Source = "stored" | "facebook" | "upload";

async function movieOf({ pageId, videoId }: Posted): Promise<Batch | null> {
  const b = await one<{ id: string }>("SELECT id FROM batches WHERE page_id = $1 AND fb_video_id = $2 AND workspace_id = $3 LIMIT 1", [pageId, videoId, currentWorkspace()]);
  return b ? getBatch(b.id) : null;
}
const NOT_POSTED: Partial<Record<Batch["status"], string>> = {
  removed: "Facebook no longer has this video.",
  scheduled: "This video isn't live on Facebook yet.",
};

/** What the video's page shows. Asks nothing of Facebook, so it can be read each time. */
export async function laterState(v: Posted) {
  const [copy, movie, account] = await Promise.all([getCopy(v), movieOf(v), getAccount(v.pageId)]);
  const original = movie ? await waitingOriginal(movie.id) : null;
  return {
    copy,
    account: account && instagramOpen() ? { id: account.id, username: account.username, needsReconnect: account.needsReconnect, aiGenerated: account.aiGenerated } : null,
    original: original ? { bytes: Number(original.bytes), until: original.until.toISOString() } : null,
    /** Why Instagram can't take it, as far as is known here: a video not posted from here is measured when it is sent. */
    unfit: movie ? unfitLater(movie) : null,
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

/** Which of a Page's videos are on Instagram, or on their way. */
export async function copiesOn(pageId: string): Promise<Record<string, { status: InstagramStatus }>> {
  const rows = await q<{ video: string; status: InstagramStatus }>(
    `SELECT COALESCE(i.fb_video_id, b.fb_video_id) AS video, i.status FROM instagram_posts i LEFT JOIN batches b ON b.id = i.batch_id
     WHERE i.workspace_id = $1 AND COALESCE(i.page_id, b.page_id) = $2 AND COALESCE(i.fb_video_id, b.fb_video_id) IS NOT NULL AND i.status <> 'cancelled'`,
    [currentWorkspace(), pageId],
  );
  return Object.fromEntries(rows.map((r) => [r.video, { status: r.status }]));
}

/**
 * What goes to Instagram right now in this workspace, and what ended in the last minutes, for the progress ring. Leaves out
 * what waits for its time, for tomorrow's limit or for a reconnect.
 */
export async function uploadsNow() {
  if (!instagramOpen()) return [];
  const rows = await q<{ id: string; title: string | null; caption: string; status: InstagramStatus; permalink: string | null; error: string | null; next_try_at: Date; progress: number | null; page_id: string; video_id: string | null; batch_id: string | null; photos: unknown[] | null }>(
    `SELECT i.id, i.photos, b.title, i.caption, i.status, i.permalink, i.error, i.next_try_at, i.progress, i.batch_id, a.page_id, COALESCE(i.fb_video_id, b.fb_video_id) AS video_id
     FROM instagram_posts i JOIN instagram_accounts a ON a.id = i.account_ref JOIN pages p ON p.id = a.page_id LEFT JOIN batches b ON b.id = i.batch_id
     WHERE i.workspace_id = $1 AND (
       (i.status IN ('waiting','uploading','processing') AND NOT (i.status = 'waiting' AND i.note IS NOT NULL) AND (i.publish_at IS NULL OR i.publish_at <= now()) AND i.keep_until > now()
         AND a.lost_at IS NULL AND p.token_enc IS NOT NULL AND (i.batch_id IS NULL OR i.alone OR b.status IN ('published','scheduled')))
       OR (i.status IN ('done','failed','refused') AND i.updated_at > now() - interval '15 minutes'))
     ORDER BY i.approved_at DESC, i.id LIMIT 50`,
    [currentWorkspace()],
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title || r.caption.split("\n").find((l) => l.trim())?.trim() || (r.photos ? "Photos" : "Reel"),
    status: r.status,
    progress: r.status === "uploading" ? (r.progress ?? 0) : null,
    url: r.permalink,
    error: r.error,
    retryAt: r.status === "waiting" && r.error ? r.next_try_at.toISOString() : null,
    bytes: 0,
    pageId: r.page_id,
    videoId: r.video_id,
    batchId: r.batch_id,
  }));
}

/** Where the bytes come from, checked before the person's yes is written down. */
async function fileFor(v: Posted, movie: Batch | null, source: Source, path: string | undefined): Promise<{ bytes: number; path: string | null }> {
  if (source === "facebook") {
    const f = await facebookCopy(v);
    if (!f) throw new InstagramError("Facebook doesn't offer this video's file. Choose the original instead.", 409);
    return { bytes: f.bytes, path: null };
  }
  if (source === "stored") {
    if (!movie?.videoPath || !(await waitingOriginal(movie.id))) throw new InstagramError("The original was already deleted here. Send Facebook's copy, or choose the original again.", 409);
    const problem = storedFileProblem("video", await blobInfo(movie.videoPath), movie.videoBytes);
    if (problem) throw new InstagramError(problem, 409);
    return { bytes: movie.videoBytes!, path: null };
  }
  if (!path || !(await ownFile(v, path))) throw new InstagramError("Choose the original video first.", 400);
  const info = await blobInfo(path);
  const problem = storedFileProblem("video", info);
  if (problem) throw new InstagramError(problem, 400);
  return { bytes: info!.size, path };
}

/** One that was planned and then deleted from Facebook can still go up from the original; only its length is unknown then. */
async function lengthOf(v: Posted, source: Source): Promise<number | null> {
  try {
    return (await videoOnPage(v.pageId, v.videoId, await tokenFor(v.pageId))).length ?? null;
  } catch (e) {
    if (source === "upload" && e instanceof ThumbError && e.status === 404 && (await getCopy(v))?.needsOriginal) return null;
    throw e;
  }
}

/** `cover`: a stored JPEG to show instead of the video's thumbnail. It belongs to the copy from here on. */
export async function sendLater(v: Posted, ask: InstagramAsk, source: Source, path?: string, publishAt?: string, cover?: string): Promise<InstagramCopy> {
  mustBeOpen(409);
  const at = chosenTime(publishAt);
  const [ref, movie] = [await accountFor(v.pageId, ask), await movieOf(v)];
  if (movie && movie.status !== "published") throw new InstagramError(NOT_POSTED[movie.status] ?? "This video isn't on Facebook yet.", 409);
  // For a video not posted from here Facebook knows the length, and whether it is this Page's.
  const durationSec = movie?.durationSec ?? (await lengthOf(v, source));
  const file = await fileFor(v, movie, source, path);
  const problem = unfitLater({ durationSec, videoBytes: file.bytes });
  if (problem) throw new InstagramError(problem, 409);
  await tx(async (c) => {
    // One that ended without a Reel makes room for this one; any other stays.
    await c.query(`DELETE FROM instagram_posts i WHERE i.workspace_id = $1 AND ((i.page_id = $2 AND i.fb_video_id = $3) OR i.batch_id = $4) AND ${MAY_SEND_AFRESH}`, [currentWorkspace(), v.pageId, v.videoId, movie?.id ?? null]);
    const { rowCount } = await c.query(
      `INSERT INTO instagram_posts (workspace_id, account_ref, batch_id, page_id, fb_video_id, source, file_path, caption, ai_generated, approved_by, publish_at, cover_path, keep_until)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, COALESCE($11::timestamptz, now()) + ${KEEP_DAYS} * interval '1 day') ON CONFLICT DO NOTHING`,
      [currentWorkspace(), ref, movie?.id ?? null, v.pageId, v.videoId, source, file.path, ask.caption, ask.aiGenerated, currentUserId(), at, cover ?? null],
    );
    if (!rowCount) throw new InstagramError("This video is already on Instagram, or on its way. Reload the page.", 409);
    if (file.path) {
      const used = await c.query("UPDATE instagram_files SET used_at = now(), multipart_id = NULL WHERE path = $1 AND used_at IS NULL", [file.path]);
      if (!used.rowCount) throw new InstagramError("Choose the original video again.", 409);
    }
    if (cover) await c.query("INSERT INTO instagram_files (path, workspace_id, page_id, fb_video_id, used_at) VALUES ($1, $2, $3, $4, now())", [cover, currentWorkspace(), v.pageId, v.videoId]);
  });
  return (await getCopy(v))!;
}

// ---- The original, uploaded again -----------------------------------------------------------------

const ownFile = (v: Posted, path: string) =>
  one<{ multipart_id: string | null }>("SELECT multipart_id FROM instagram_files WHERE path = $1 AND workspace_id = $2 AND page_id = $3 AND fb_video_id = $4 AND used_at IS NULL", [path, currentWorkspace(), v.pageId, v.videoId]);

/** Links for the browser to send the file straight to private storage. Unused after a day, it is deleted. */
export async function startFile(v: Posted, f: { name: string; size: number; contentType: string }) {
  mustBeOpen(409);
  if (!(await getAccount(v.pageId))) throw new InstagramError("This Page has no Instagram account.", 409);
  if (!storageReady()) throw new InstagramError("File storage is not set up yet.", 503);
  if (!VIDEO_TYPES.includes(f.contentType)) throw new InstagramError("Upload an MP4 video.", 400);
  if (f.size > MAX_BYTES) throw new InstagramError("That file is over Instagram's 300 MB.", 413);
  const key = newKey("", f.name, `instagram/${v.pageId}/`);
  const parts = f.size > SINGLE_PUT_MAX ? await startMultipart(key, f.contentType, f.size) : null;
  await q("INSERT INTO instagram_files (path, workspace_id, page_id, fb_video_id, multipart_id) VALUES ($1, $2, $3, $4, $5)", [key, currentWorkspace(), v.pageId, v.videoId, parts?.uploadId ?? null]);
  return parts ? { mode: "multipart" as const, key, ...parts } : { mode: "single" as const, key, url: await signedPut(key) };
}
export async function finishFile(v: Posted, key: string, parts: { partNumber: number; etag: string }[]) {
  const f = await ownFile(v, key);
  if (!f?.multipart_id) throw new InstagramError("That upload is no longer open. Choose the file again.", 409);
  await completeMultipart(key, f.multipart_id, parts);
  await q("UPDATE instagram_files SET multipart_id = NULL WHERE path = $1", [key]);
}
/** The person stopped it, or chose another file: the next clean-up deletes what arrived. */
export async function dropFile(v: Posted, key: string) {
  const f = await ownFile(v, key);
  if (!f) return;
  if (f.multipart_id) await abortMultipart(key, f.multipart_id);
  await q("UPDATE instagram_files SET used_at = now(), multipart_id = NULL WHERE path = $1 AND used_at IS NULL", [key]);
}
