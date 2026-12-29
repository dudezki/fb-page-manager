import { blobInfo, newKey, putObject, readBuffer, storedFileProblem } from "../batches/media.js";
import { getBatch } from "../batches/repository.js";
import { q, tx } from "../db.js";
import { imageSize } from "../motion/rules.js";
import { currentUserId } from "../spend/context.js";
import { currentWorkspace } from "../workspace.js";
import { InstagramError, mustBeOpen } from "./access.js";
import { accountFor, ANOTHER_VIDEO, getCopy, KEEP_DAYS, MAY_SEND_AFRESH, unfitLater, type InstagramAsk, type InstagramCopy, type InstagramStatus } from "./plan.js";
import { chosenTime } from "./schedule.js";

/**
 * Posts on Instagram without one on Facebook: a movie from Uploads as a Reel, or photos. Each has its own yes, given
 * through an AI app (aiApps/instagram.ts). post.ts sends them like any other.
 */

/** Instagram's limits for a photo. https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media */
export const PHOTO_MAX_BYTES = 8 * 1024 ** 2;
/** Instagram takes 20 in one post; this app keeps to its own limit for photo posts. */
export const PHOTOS_MAX = 10;
export const ALT_MAX = 1000;
const TALLEST = 4 / 5;
const WIDEST = 1.91;
const SLACK = 0.005; // whole pixels rarely hit a ratio exactly
/** Photos go up right away, so they are kept only this long when that doesn't work. */
const PHOTO_KEEP_HOURS = 24;

export interface Photo {
  path: string;
  alt: string;
}

/** Whether a JPEG is shown on its side: cameras store a tall photo lying down, with a note (EXIF orientation 5 to 8). */
function turned(b: Buffer): boolean {
  let i = 2;
  while (i + 4 < b.length && b[i] === 0xff && b[i + 1] !== 0xda) {
    const size = b.readUInt16BE(i + 2);
    if (b[i + 1] === 0xe1 && b.toString("latin1", i + 4, i + 10) === "Exif\0\0") {
      const t = b.subarray(i + 10, i + 2 + size);
      if (t.length < 8) return false;
      const little = t.toString("latin1", 0, 2) === "II";
      const u16 = (at: number) => (at + 2 > t.length ? 0 : little ? t.readUInt16LE(at) : t.readUInt16BE(at));
      const start = little ? t.readUInt32LE(4) : t.readUInt32BE(4);
      for (let n = 0; n < u16(start); n++) if (u16(start + 2 + n * 12) === 0x0112) return u16(start + 10 + n * 12) >= 5;
      return false;
    }
    i += 2 + size;
  }
  return false;
}

/** Why Instagram can't take this photo, or null when it can. */
export function photoProblem(b: Buffer): string | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return "Instagram takes only JPEG photos. Save it as a JPEG and send it again.";
  if (b.length > PHOTO_MAX_BYTES) return "Instagram takes photos up to 8 MB. Use a smaller JPEG.";
  const size = imageSize(b);
  if (!size?.width || !size.height) return "This photo's size can't be read. Save it as a JPEG again.";
  const [w, h] = turned(b) ? [size.height, size.width] : [size.width, size.height];
  if (w / h < TALLEST - SLACK) return `This photo is too tall for Instagram (${w} × ${h}). It takes 4:5 at most, such as 1080 × 1350.`;
  if (w / h > WIDEST + SLACK) return `This photo is too wide for Instagram (${w} × ${h}). It takes 1.91:1 at most, such as 1080 × 566.`;
  return null;
}

/** Writes photos down to go up right away. Their files belong to the post from here on. */
export async function sendPhotos(pageId: string, ask: InstagramAsk, photos: Photo[]): Promise<{ id: string }> {
  mustBeOpen(409);
  if (!photos.length || photos.length > PHOTOS_MAX) throw new InstagramError(`An Instagram post holds 1 to ${PHOTOS_MAX} photos.`, 400);
  const ref = await accountFor(pageId, ask);
  return tx(async (c) => {
    const r = await c.query<{ id: string }>(
      `INSERT INTO instagram_posts (workspace_id, account_ref, page_id, alone, photos, caption, ai_generated, approved_by, keep_until)
       VALUES ($1, $2, $3, true, $4, $5, $6, $7, now() + ${PHOTO_KEEP_HOURS} * interval '1 hour') RETURNING id`,
      [currentWorkspace(), ref, pageId, JSON.stringify(photos), ask.caption, ask.aiGenerated, currentUserId()],
    );
    for (const path of new Set(photos.map((p) => p.path))) await c.query("INSERT INTO instagram_files (path, workspace_id, page_id, used_at) VALUES ($1, $2, $3, now())", [path, currentWorkspace(), pageId]);
    return r.rows[0]!;
  });
}

/** Whether Instagram takes this movie's thumbnail as a cover; for any other it picks a frame. */
export async function usableThumb(path: string | null): Promise<string | null> {
  const info = path ? await blobInfo(path) : null;
  return info?.contentType === "image/jpeg" && info.size <= PHOTO_MAX_BYTES ? path : null;
}
/** Written down before it is stored, so one that ends up unused is deleted after a day. */
async function copyOfThumb(pageId: string, thumb: string): Promise<string> {
  const path = newKey("", "cover.jpg", `instagram/${pageId}/`);
  await q("INSERT INTO instagram_files (path, workspace_id, page_id) VALUES ($1, $2, $3)", [path, currentWorkspace(), pageId]);
  await putObject(path, Buffer.from(await readBuffer(thumb)), "image/jpeg");
  return path;
}

/**
 * A movie from Uploads that goes to Instagram without a post on Facebook, now or at a set time. The movie stays in
 * Uploads, so it can still be posted on the Page later. `file` and `thumb` are the ones approved. The movie can still be
 * edited while the Reel waits, so its cover is a copy of that thumbnail. `cover`: as in later.ts, and `thumb` is null then.
 */
export async function sendAlone(pageId: string, movieId: string, { file, thumb }: { file: string; thumb: string | null }, ask: InstagramAsk, publishAt?: string, cover?: string): Promise<InstagramCopy> {
  mustBeOpen(409);
  const at = chosenTime(publishAt);
  const ref = await accountFor(pageId, ask);
  const movie = await getBatch(movieId);
  const changed = () => new InstagramError("This movie was changed or posted after it was prepared. Prepare it again.", 409);
  if (!movie || movie.videoPath !== file) throw changed();
  const problem = storedFileProblem("video", await blobInfo(file), movie.videoBytes) ?? unfitLater(movie);
  if (problem) throw new InstagramError(problem, 409);
  if (thumb && movie.thumbPath !== thumb) throw changed();
  const copied = thumb && (await copyOfThumb(pageId, thumb));
  await tx(async (c) => {
    // Held until the post is written down, so nobody posts or changes the movie in between.
    const held = await c.query(
      `UPDATE batches SET page_id = $3 WHERE id = $1 AND workspace_id = $2 AND (page_id IS NULL OR page_id = $3) AND video_path = $4 AND status NOT IN ('uploading','scheduled','published','removed') RETURNING id`,
      [movieId, currentWorkspace(), pageId, file],
    );
    if (!held.rowCount) throw changed();
    // Makes room: the plan of a Facebook post that never went out, or one that ended without a Reel.
    await c.query(`DELETE FROM instagram_posts i WHERE i.workspace_id = $1 AND i.batch_id = $2 AND ((i.status = 'waiting' AND NOT i.alone) OR ${MAY_SEND_AFRESH})`, [currentWorkspace(), movieId]);
    const { rowCount } = await c.query(
      `INSERT INTO instagram_posts (workspace_id, account_ref, batch_id, page_id, alone, file_path, caption, ai_generated, approved_by, publish_at, cover_path, keep_until)
       VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8, $9, $10, COALESCE($9::timestamptz, now()) + ${KEEP_DAYS} * interval '1 day') ON CONFLICT DO NOTHING`,
      [currentWorkspace(), ref, movieId, pageId, file, ask.caption, ask.aiGenerated, currentUserId(), at, cover ?? copied],
    );
    if (!rowCount) throw new InstagramError("This movie is already on Instagram, or on its way.", 409);
    if (cover) await c.query("INSERT INTO instagram_files (path, workspace_id, page_id, used_at) VALUES ($1, $2, $3, now())", [cover, currentWorkspace(), pageId]);
    if (copied) await c.query("UPDATE instagram_files SET used_at = now() WHERE path = $1", [copied]);
  });
  return (await getCopy(movieId))!;
}

/**
 * The movie got another video, which nobody approved for Instagram: a Reel of the old one that isn't up yet ends here, and
 * says why. post.ts checks the file as well, for a round that is already running.
 */
export const stopForNewVideo = (movieId: string) =>
  q(
    `UPDATE instagram_posts SET status = 'refused', error = $3, container_id = NULL, lease_id = NULL, lease_until = NULL, note = NULL, updated_at = now()
     WHERE batch_id = $1 AND workspace_id = $2 AND alone AND status IN ('waiting','uploading','processing','failed') AND NOT publishing AND media_id IS NULL`,
    [movieId, currentWorkspace(), ANOTHER_VIDEO],
  );

export interface AlonePost {
  /** A Reel is known by its movie, photos by the post itself. */
  movieId: string | null;
  photoPostId: string | null;
  photos: number;
  caption: string;
  title: string | null;
  status: InstagramStatus;
  publishAt: string | null;
  url: string | null;
}
/** The Page's posts on Instagram alone, newest first. `waiting`: only those that wait for their time, soonest first. */
export async function alonePosts(pageId: string, waiting = false): Promise<AlonePost[]> {
  const rows = await q<{ id: string; batch_id: string | null; photos: Photo[] | null; caption: string; title: string | null; status: InstagramStatus; publish_at: Date | null; permalink: string | null }>(
    `SELECT i.id, i.batch_id, i.photos, i.caption, b.title, i.status, i.publish_at, i.permalink FROM instagram_posts i LEFT JOIN batches b ON b.id = i.batch_id
     WHERE i.workspace_id = $1 AND i.page_id = $2 AND i.alone AND ${waiting ? "i.status = 'waiting' AND i.publish_at IS NOT NULL ORDER BY i.publish_at, i.id" : "i.status <> 'cancelled' ORDER BY i.approved_at DESC, i.id"} LIMIT 50`,
    [currentWorkspace(), pageId],
  );
  return rows.map((r) => ({ movieId: r.batch_id, photoPostId: r.photos && r.id, photos: r.photos?.length ?? 0, caption: r.caption, title: r.title || null, status: r.status, publishAt: r.publish_at?.toISOString() ?? null, url: r.permalink }));
}
