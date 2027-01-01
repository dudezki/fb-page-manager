import { randomUUID } from "node:crypto";
import { abortMultipart, blobInfo, deleteBlobs, readAll, readRange, storedFileProblem } from "../batches/media.js";
import { getBatch, type Batch } from "../batches/repository.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { releaseVideo } from "../facebook/publish.js";
import { ThumbError } from "../facebook/thumbnails.js";
import { decryptSecret, encryptSecret } from "../security.js";
import { inWorkspace } from "../workspace.js";
import { accessFor } from "./channels.js";
import { facebookFile, FileChanged, readFacebook } from "./facebookFile.js";
import { askUpload, GoogleError, openUpload, sendPart, setThumbnail, videoState, type Standing } from "./google.js";
import { NEXT_DAY, returnUpload, takeUpload } from "./quota.js";

/**
 * Sends approved copies to YouTube, a round at a time, from the 5-minute cron job. A copy starts only once Facebook has
 * the movie. Its progress is saved after every part, so a round that is cut off goes on where YouTube says it stopped
 * and never makes a second video. Nothing here changes the Facebook post.
 */

/** YouTube takes parts in multiples of 256 KB. One part is held in memory. */
const PART_BYTES = Number(process.env.YOUTUBE_PART_BYTES) || 32 * 1024 ** 2; // env override is for tests
const ROUND_BUDGET_MS = 200_000; // leaves room for a last part in the function's 300 s
const LEASE = "interval '6 minutes'"; // longer than a function can run
const MAX_TRIES = 10;
/** What YouTube takes for a thumbnail. */
export const THUMB_MAX_BYTES = 2 * 1024 ** 2;

interface Row {
  id: string;
  workspace_id: string;
  channel_ref: string;
  /** The movie, when the video was posted from here. */
  batch_id: string | null;
  page_id: string | null;
  fb_video_id: string | null;
  source: "stored" | "facebook" | "upload";
  file_path: string | null;
  fingerprint: string | null;
  notify: boolean;
  /** Sent without a post on Facebook. `file_path` is then the movie's file as it was approved. */
  alone: boolean;
  /** A thumbnail approved with this upload, instead of the movie's own. */
  thumb_path: string | null;
  /** From an AI app that may go past the workspace's daily share. */
  uncapped: boolean;
  title: string;
  description: string;
  tags: string[];
  visibility: "private" | "unlisted" | "public";
  made_for_kids: boolean;
  synthetic_media: boolean;
  publish_at: Date | null;
  status: "waiting" | "queued" | "uploading" | "processing";
  upload_url_enc: string | null;
  bytes_total: string | null;
  bytes_sent: string;
  last_part_sent: boolean;
  youtube_id: string | null;
  attempts: number;
  lease_id: string;
  /** Opened in this very round, so its file was just looked at. */
  opened?: boolean;
}

/** The claim was taken away: the person stopped it, disconnected the channel, or another round has it. */
class Stopped extends Error {}
/** Ends the copy with words for the person. `final`: sending it again wouldn't help. */
class Ends extends Error {
  constructor(
    message: string,
    readonly final = false,
  ) {
    super(message);
  }
}

/** Saves progress, only while this round still holds the claim. `sql` comes from this file alone. */
async function save(r: Row, sql: string, values: unknown[] = []) {
  const kept = await q(`UPDATE youtube_uploads SET ${sql}, updated_at = now() WHERE id = $1 AND lease_id = $2 RETURNING id`, [r.id, r.lease_id, ...values]);
  if (!kept.length) throw new Stopped();
}
const RELEASE = "lease_id = NULL, lease_until = NULL";

/** The next copy with something to do; the one that waited longest goes first, so a long movie doesn't hold up the rest. */
const claim = () =>
  one<Row>(
    `UPDATE youtube_uploads SET lease_id = $1, lease_until = now() + ${LEASE} WHERE id = (
       SELECT u.id FROM youtube_uploads u LEFT JOIN batches b ON b.id = u.batch_id JOIN youtube_channels c ON c.id = u.channel_ref JOIN workspaces w ON w.id = u.workspace_id
       WHERE u.status IN ('waiting','queued','uploading','processing') AND (u.batch_id IS NULL OR u.alone OR b.status IN ('published','scheduled','removed')) AND u.next_try_at <= now() AND u.keep_until > now()
         AND (u.lease_until IS NULL OR u.lease_until < now()) AND c.refresh_token_enc IS NOT NULL AND w.suspended_at IS NULL
         AND ($2::uuid[] IS NULL OR u.workspace_id = ANY($2)) -- the ones YouTube is switched on for
       ORDER BY u.next_try_at, u.updated_at LIMIT 1 FOR UPDATE OF u SKIP LOCKED) RETURNING *`,
    [randomUUID(), config.youtube.workspaces === "all" ? null : config.youtube.workspaces],
  );

const FAILURES: Record<string, string> = {
  uploadAborted: "The upload was cut off.",
  codec: "YouTube can't read this video's format.",
  conversion: "YouTube couldn't convert this video.",
  emptyFile: "YouTube received an empty file.",
  invalidFile: "YouTube says this isn't a valid video file.",
  tooSmall: "YouTube says the file is too small.",
};
const REJECTIONS: Record<string, string> = {
  claim: "YouTube blocked it over a copyright claim.",
  copyright: "YouTube blocked it for copyright.",
  duplicate: "YouTube says it's a copy of a video already on the channel.",
  inappropriate: "YouTube says it breaks its rules.",
  legal: "YouTube blocked it for legal reasons.",
  length: "It's longer than this channel may upload. Verify the channel's phone number on YouTube to go past 15 minutes.",
  termsOfUse: "YouTube says it breaks its terms.",
  trademark: "YouTube blocked it over a trademark.",
  uploaderAccountClosed: "The channel's account was closed.",
  uploaderAccountSuspended: "The channel's account was suspended.",
};

/** A start YouTube never got, or couldn't take just then, doesn't count towards the day. */
async function startOrRefund<T>(uncapped: boolean, start: () => Promise<T>): Promise<T> {
  try {
    return await start();
  } catch (e) {
    if (e instanceof GoogleError && e.passing) await returnUpload(uncapped);
    throw e;
  }
}

const GONE = "The stored video is gone.";
const NOT_OFFERED = "Facebook doesn't offer this video's file. Send the original instead.";
/** Where the stored file is, for an upload that has one. One sent alone stops when the movie got another file since the yes. */
const storedAt = (r: Row, b: Batch | null) =>
  r.source === "upload" ? { path: r.file_path, bytes: Number(r.bytes_total) } : { path: r.alone && b?.videoPath !== r.file_path ? null : (b?.videoPath ?? null), bytes: b?.videoBytes ?? 0 };

/** The file as it is now, or an end when there is none to send. */
async function look(r: Row, b: Batch | null): Promise<{ bytes: number; fingerprint: string | null }> {
  if (r.source === "facebook") {
    try {
      return await facebookFile(r.page_id!, r.fb_video_id!);
    } catch (e) {
      if (e instanceof ThumbError && e.status === 404) throw new Ends(NOT_OFFERED, true);
      throw e;
    }
  }
  const { path, bytes } = storedAt(r, b);
  const problem = path ? storedFileProblem("video", await blobInfo(path), bytes) : GONE;
  if (problem) throw new Ends(problem.replace(" Upload it again.", ""), true);
  return { bytes, fingerprint: null };
}

async function open(r: Row, b: Batch | null): Promise<void> {
  const file = await look(r, b);
  const access = await accessFor(r.channel_ref);
  const taken = await takeUpload(r.uncapped);
  if (taken !== "ok") {
    const why = taken === "app" ? "All of today's YouTube uploads in this app are used." : "This workspace's YouTube uploads for today are used.";
    return save(r, `status = 'queued', next_try_at = ${NEXT_DAY}, note = $3, ${RELEASE}`, [`${why} It goes up tomorrow.`]);
  }
  // A time that has passed meanwhile means now.
  const publishAt = r.publish_at && r.publish_at.getTime() > Date.now() + 60_000 ? r.publish_at.toISOString() : null;
  const address = await startOrRefund(r.uncapped, () => openUpload(access, { title: r.title, description: r.description, tags: r.tags, visibility: r.visibility, madeForKids: r.made_for_kids, syntheticMedia: r.synthetic_media, publishAt, notify: r.notify }, file.bytes));
  await save(r, "status = 'uploading', upload_url_enc = $3, bytes_total = $4, bytes_sent = 0, last_part_sent = false, fingerprint = $5, note = NULL", [encryptSecret(address), file.bytes, file.fingerprint]);
  Object.assign(r, { status: "uploading", upload_url_enc: encryptSecret(address), bytes_total: String(file.bytes), bytes_sent: "0", last_part_sent: false, fingerprint: file.fingerprint, opened: true });
}

const START_OVER = `status = 'queued', upload_url_enc = NULL, bytes_sent = 0, attempts = attempts + 1, next_try_at = now() + interval '5 minutes', ${RELEASE}`;

async function transfer(r: Row, b: Batch | null, deadline: number): Promise<void> {
  const total = Number(r.bytes_total);
  const address = decryptSecret(r.upload_url_enc!);
  const facebook = r.source === "facebook";
  // Going on with another file would make a broken video. Once the last part is out, YouTube is only asked how it stands.
  if (facebook && !r.opened && !r.last_part_sent) {
    const now = await look(r, b);
    if (now.bytes !== total || now.fingerprint !== r.fingerprint) throw new FileChanged();
  }
  // Always from what YouTube has: the answer to an earlier part may have been lost.
  let at: Standing = await askUpload(address, total);
  while (at !== "expired" && !("videoId" in at)) {
    const from = at.received;
    // Only real progress starts the count of tries over; otherwise a part that always fails would be sent for days.
    await save(r, `attempts = CASE WHEN $3 > bytes_sent THEN 0 ELSE attempts END, bytes_sent = $3, lease_until = now() + ${LEASE}`, [from]);
    if (Date.now() > deadline) return save(r, `next_try_at = now(), ${RELEASE}`);
    const to = Math.min(from + PART_BYTES, total);
    if (from >= total) throw new GoogleError(503, "notFinished", "YouTube has the whole file but hasn't confirmed it.");
    const { path } = storedAt(r, b);
    if (!facebook && !path) throw new Ends(GONE, true);
    const part = facebook ? await readFacebook(r.page_id!, r.fb_video_id!, from, to - 1, total) : await readRange(path!, from, to - 1);
    // From here on the video may exist even if no answer comes, so it is never simply started over.
    if (to === total) await save(r, `last_part_sent = true, lease_until = now() + ${LEASE}`);
    const next = await sendPart(address, part, from, total);
    if (next !== "expired" && "received" in next && next.received <= from) throw new GoogleError(503, "noProgress", "YouTube didn't take the last part.");
    at = next;
  }
  if (at === "expired") {
    if (r.last_part_sent || (await one("SELECT 1 FROM youtube_uploads WHERE id = $1 AND last_part_sent", [r.id])))
      throw new Ends("YouTube didn't confirm the upload. Look in YouTube Studio before trying again, or it may appear twice.");
    return save(r, START_OVER);
  }
  await save(r, `status = 'processing', youtube_id = $3, upload_url_enc = NULL, bytes_sent = bytes_total, attempts = 0, next_try_at = now() + interval '2 minutes', note = NULL, ${RELEASE}`, [at.videoId]);
}

async function followUp(r: Row, b: Batch | null): Promise<void> {
  const access = await accessFor(r.channel_ref);
  const s = await videoState(access, r.youtube_id!);
  if (s.state === "missing") throw new Ends("The video is no longer on YouTube.", true);
  if (s.state === "failed") throw new Ends(FAILURES[s.reason] ?? "YouTube couldn't process this video.");
  if (s.state === "rejected") throw new Ends(REJECTIONS[s.reason] ?? "YouTube refused this video.", true);
  if (s.state === "working") return save(r, `attempts = attempts + 1, next_try_at = now() + LEAST(60, 5 * power(2, LEAST(attempts, 6))) * interval '1 minute', ${RELEASE}`);
  const picture = r.thumb_path ?? b?.thumbPath;
  await save(r, `status = 'done', note = $3, ${RELEASE}`, [picture ? await thumbnail(access, r.youtube_id!, picture) : null]);
}

/** The video's thumbnail. The video is up whatever happens here, so a problem is only noted. */
async function thumbnail(access: string, videoId: string, path: string): Promise<string | null> {
  const instead = " YouTube picked a frame instead.";
  try {
    const image = await readAll(path);
    if (!["image/jpeg", "image/png"].includes(image.type)) return `YouTube takes only JPG and PNG thumbnails.${instead}`;
    if (image.size > THUMB_MAX_BYTES) return `The thumbnail is over YouTube's 2 MB.${instead}`;
    await setThumbnail(access, videoId, image);
    return null;
  } catch (e) {
    if (e instanceof GoogleError && e.status === 403 && !e.outOfQuota) return `This channel can't use its own thumbnails until its phone number is verified on YouTube.${instead}`;
    return `YouTube didn't take the thumbnail.${instead}`;
  }
}

async function step(r: Row, deadline: number) {
  const b = r.batch_id ? await getBatch(r.batch_id) : null;
  try {
    if (r.batch_id && !b) throw new Stopped();
    if (r.status === "processing") return await followUp(r, b);
    if (b?.status === "removed" && !r.alone) throw new Ends("The post was removed from Facebook, so it wasn't sent to YouTube.", true);
    if (!r.upload_url_enc) await open(r, b);
    if (r.status === "uploading") await transfer(r, b, deadline);
  } catch (e) {
    if (e instanceof Stopped) return;
    await settle(r, e).catch((s: unknown) => {
      if (!(s instanceof Stopped)) throw s;
    });
  } finally {
    if (r.batch_id) await releaseCopy(r.batch_id);
  }
}

/** Decides what a problem means for the copy: wait, try again later, or end. */
async function settle(r: Row, e: unknown): Promise<void> {
  if (e instanceof Ends) return save(r, `status = $3, error = $4, upload_url_enc = NULL, note = NULL, ${RELEASE}`, [e.final ? "refused" : "failed", e.message]);
  // Nothing whole has reached YouTube yet, so what arrived there is thrown away.
  if (e instanceof FileChanged && !r.last_part_sent) return save(r, START_OVER);
  if (e instanceof GoogleError) {
    console.warn(JSON.stringify({ event: "youtube_upload_problem", batch: r.batch_id ?? r.fb_video_id, at: r.status, status: e.status, reason: e.reason }));
    if (e.lostAccess) return save(r, `note = NULL, ${RELEASE}`); // Settings and the movie ask for a reconnect; the claim skips it until then
    if (e.outOfQuota) return save(r, `next_try_at = ${NEXT_DAY}, note = 'YouTube takes no more uploads today. It continues tomorrow.', ${RELEASE}`);
    if (!e.passing && r.status !== "processing") return save(r, `status = 'failed', error = $3, upload_url_enc = NULL, note = NULL, ${RELEASE}`, [`YouTube refused it: ${e.message}`]);
  } else console.warn(`YouTube copy of ${r.batch_id ?? r.fb_video_id}:`, e instanceof Error ? e.message : e);
  // Once YouTube has the video it is only being asked how it is doing, so that never turns into "try again".
  if (r.status !== "processing" && r.attempts + 1 >= MAX_TRIES)
    return save(r, `status = 'failed', error = 'It couldn''t be sent after several tries. Look in YouTube Studio before trying again.', upload_url_enc = NULL, note = NULL, ${RELEASE}`);
  await save(r, `attempts = attempts + 1, next_try_at = now() + LEAST(120, 5 * power(2, LEAST(attempts, 6))) * interval '1 minute', ${RELEASE}`);
}

/** Deletes the stored video if YouTube was the last to need it. */
export async function releaseCopy(batchId: string) {
  const b = await getBatch(batchId);
  if (b) await releaseVideo(b);
}

/** Copies whose 7 days are over: said so, and their files deleted. Runs also while YouTube is switched off. */
async function expire() {
  const over = await q<{ batch_id: string | null; workspace_id: string }>(
    `UPDATE youtube_uploads SET status = CASE WHEN status = 'processing' THEN 'done' ELSE 'refused' END, upload_url_enc = NULL, ${RELEASE}, updated_at = now(),
       note = CASE WHEN status = 'processing' THEN 'YouTube has the video but hasn''t finished with it. Look in YouTube Studio.' END,
       error = CASE WHEN last_part_sent AND status = 'uploading' THEN 'YouTube never confirmed the upload. Look in YouTube Studio: the video may be there.' WHEN status <> 'processing' THEN COALESCE(error || ' ', '') || 'It wasn''t sent within 7 days' || CASE WHEN source = 'facebook' OR alone THEN '.' ELSE ', so the stored video was deleted.' END END
     WHERE status IN ('waiting','queued','uploading','processing','failed') AND keep_until <= now() AND (lease_until IS NULL OR lease_until < now())
       AND NOT EXISTS (SELECT 1 FROM batches b WHERE b.id = batch_id AND b.status = 'uploading') RETURNING batch_id, workspace_id`,
  );
  for (const o of over) await inWorkspace(o.workspace_id, async () => o.batch_id && (await releaseCopy(o.batch_id)));
  return over.length;
}

/**
 * Deletes originals and thumbnails stored for YouTube alone once nothing needs them: YouTube is done, the upload ended or is gone, or
 * nobody pressed Upload within a day. One that can't be deleted now keeps its row, and the next pass tries again.
 */
export async function sweepFiles(limit = 20) {
  const loose = await q<{ path: string; multipart_id: string | null }>(
    `SELECT path, multipart_id FROM youtube_files f WHERE (used_at IS NOT NULL OR created_at < now() - interval '1 day')
       AND NOT EXISTS (SELECT 1 FROM youtube_uploads u WHERE f.path IN (u.file_path, u.thumb_path) AND (u.status NOT IN ('done','refused','cancelled') OR u.lease_until > now())) ORDER BY created_at LIMIT $1`,
    [limit],
  );
  for (const f of loose) {
    try {
      if (f.multipart_id) await abortMultipart(f.path, f.multipart_id);
      await deleteBlobs([f.path], { throwOnError: true });
      await q("DELETE FROM youtube_files WHERE path = $1", [f.path]);
    } catch (e) {
      console.warn("A file sent for YouTube couldn't be deleted yet:", e instanceof Error ? e.message : e);
    }
  }
}

/** One pass of the cron job: works through what is due until its time is up. */
export async function runUploads(budgetMs = ROUND_BUDGET_MS) {
  const deadline = Date.now() + budgetMs;
  const expired = await expire();
  let rounds = 0;
  while (config.youtube.on && Date.now() < deadline) {
    const r = await claim();
    if (!r) break;
    rounds++;
    await inWorkspace(r.workspace_id, () => step(r, deadline));
  }
  await sweepFiles();
  return { rounds, expired };
}
