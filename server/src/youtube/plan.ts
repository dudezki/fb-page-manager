import type { Batch } from "../batches/repository.js";
import { one, q } from "../db.js";
import { currentUserId } from "../spend/context.js";
import { decryptSecret } from "../security.js";
import { currentWorkspace } from "../workspace.js";
import { mustBeOpen, youtubeOpen } from "./access.js";
import { getTwin, type Visibility } from "./channels.js";
import { dropUpload, YouTubeError } from "./google.js";

/** What a movie's YouTube copy will be, as the person approved it, and how it is getting on. upload.ts does the sending. */

export interface YouTubeAsk {
  /** The channel named on the screen where they said yes. */
  channelId: string;
  title: string;
  description: string;
  visibility: Visibility;
  madeForKids: boolean;
  syntheticMedia: boolean;
}
export type YouTubeStatus = "waiting" | "queued" | "uploading" | "processing" | "done" | "failed" | "refused" | "cancelled";
export interface YouTubeCopy {
  status: YouTubeStatus;
  channel: string;
  title: string;
  visibility: Visibility;
  publishAt: string | null;
  /** 0 to 1 while it is being sent. */
  progress: number | null;
  /** Its page on YouTube, once the file has arrived. */
  url: string | null;
  note: string | null;
  error: string | null;
  /** "Try again" works until this time; then the stored file is deleted. */
  keepUntil: string;
  /** Nothing is sent until the channel is connected again, or YouTube is switched back on. */
  hold: "reconnect" | "off" | null;
  canStop: boolean;
}

/** The stored file is kept for YouTube this long at most, sent or not. */
export const KEEP_DAYS = 7;
export const TITLE_MAX = 100;
export const DESCRIPTION_MAX_BYTES = 5000;

/**
 * True while YouTube may still need the stored file of the movie `b`: not finished, and inside the 7 days. A round that is
 * running keeps it a little longer, so the file is never pulled away mid-send.
 */
export const NEEDS_FILE = `EXISTS (SELECT 1 FROM youtube_uploads y WHERE y.batch_id = b.id AND y.status NOT IN ('done','refused','cancelled') AND (y.keep_until > now() OR y.lease_until > now()))`;
export const youtubeNeedsFile = async (batchId: string) => !!(await one(`SELECT 1 FROM batches b WHERE b.id = $1 AND ${NEEDS_FILE}`, [batchId]));

export type Planned = YouTubeAsk & { ref: string };
/** Checked before anything goes to Facebook. `ask`: the details the person approved with this very post, or null for none. */
export async function planFor(b: Batch, ask: YouTubeAsk | null): Promise<Planned | null> {
  if (ask === null || !b.pageId) return null;
  mustBeOpen(409, " Turn off “Also post to YouTube” to post to Facebook only.");
  const twin = await getTwin(b.pageId);
  if (!twin || twin.id !== ask.channelId) throw new YouTubeError("This Page's YouTube channel changed. Reload the page and check it.", 409);
  if (twin.needsReconnect) throw new YouTubeError("YouTube needs to be connected again in Settings, or turn off “Also post to YouTube”.", 409);
  return { ...ask, ref: twin.ref };
}

/** Writes the plan down as the Facebook post starts. It replaces the plan of an earlier try that Facebook refused. */
export async function savePlan(b: Batch, plan: Planned | null, scheduledFor: string | null) {
  await q("DELETE FROM youtube_uploads WHERE batch_id = $1 AND workspace_id = $2 AND youtube_id IS NULL AND NOT last_part_sent", [b.id, currentWorkspace()]);
  if (!plan) return;
  await q(
    `INSERT INTO youtube_uploads (workspace_id, channel_ref, batch_id, title, description, visibility, made_for_kids, synthetic_media, publish_at, approved_by, bytes_total, keep_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + ${KEEP_DAYS} * interval '1 day') ON CONFLICT (batch_id) DO NOTHING`,
    // Only a public video can have a time: YouTube turns a scheduled one public by itself.
    [currentWorkspace(), plan.ref, b.id, plan.title, plan.description, plan.visibility, plan.madeForKids, plan.syntheticMedia, plan.visibility === "public" ? scheduledFor : null, currentUserId(), b.videoBytes],
  );
}

/** Posted early on Facebook: YouTube follows, unless its copy already went up with the old time. */
export const dropPublishTime = (batchId: string) =>
  q("UPDATE youtube_uploads SET publish_at = NULL WHERE batch_id = $1 AND workspace_id = $2 AND status IN ('waiting','queued') AND lease_until IS NULL", [batchId, currentWorkspace()]);

export async function getCopy(batchId: string): Promise<YouTubeCopy | null> {
  const r = await one<Record<string, unknown>>("SELECT u.*, c.title AS channel, c.refresh_token_enc IS NULL AS lost FROM youtube_uploads u JOIN youtube_channels c ON c.id = u.channel_ref WHERE u.batch_id = $1 AND u.workspace_id = $2", [batchId, currentWorkspace()]);
  if (!r) return null;
  const moving = ["waiting", "queued", "uploading", "processing"].includes(r.status as string);
  return {
    status: r.status as YouTubeStatus,
    channel: r.channel as string,
    title: r.title as string,
    visibility: r.visibility as Visibility,
    publishAt: (r.publish_at as Date | null)?.toISOString() ?? null,
    progress: r.status === "uploading" && Number(r.bytes_total) > 0 ? Math.min(1, Number(r.bytes_sent) / Number(r.bytes_total)) : null,
    url: r.youtube_id ? `https://www.youtube.com/watch?v=${encodeURIComponent(r.youtube_id as string)}` : null,
    note: (r.note as string) ?? null,
    error: (r.error as string) ?? null,
    keepUntil: (r.keep_until as Date).toISOString(),
    hold: !moving ? null : !youtubeOpen() ? "off" : r.lost ? "reconnect" : null,
    canStop: ["waiting", "queued", "uploading"].includes(r.status as string) && !r.last_part_sent,
  };
}

/** Sends it again from the start. Only after a failure, and only while the file is still stored. */
export async function retryCopy(batchId: string) {
  mustBeOpen();
  const again = await q(
    `UPDATE youtube_uploads SET status = 'queued', upload_url_enc = NULL, bytes_sent = 0, last_part_sent = false, youtube_id = NULL, attempts = 0, next_try_at = now(), error = NULL, note = NULL, updated_at = now()
     WHERE batch_id = $1 AND workspace_id = $2 AND status = 'failed' AND keep_until > now() AND (lease_until IS NULL OR lease_until < now()) RETURNING id`,
    [batchId, currentWorkspace()],
  );
  if (!again.length) throw new YouTubeError("This can't be sent to YouTube again. Upload it on YouTube instead.", 409);
}

/** Stops a copy that hasn't fully arrived. YouTube keeps nothing of an unfinished upload. */
export async function cancelCopy(batchId: string) {
  // The round that may be running notices before its next part, because its claim is taken away.
  const r = await one<{ address: string | null }>(
    `UPDATE youtube_uploads u SET status = 'cancelled', upload_url_enc = NULL, lease_id = NULL, lease_until = NULL, note = NULL, error = NULL, updated_at = now()
     FROM (SELECT id, upload_url_enc AS address FROM youtube_uploads WHERE batch_id = $1 AND workspace_id = $2 FOR UPDATE) old
     WHERE u.id = old.id AND u.status IN ('waiting','queued','uploading','failed') AND NOT u.last_part_sent RETURNING old.address`,
    [batchId, currentWorkspace()],
  );
  if (!r) throw new YouTubeError("It's too late to stop this. Change or delete it in YouTube Studio.", 409);
  if (r.address) await dropUpload(decryptSecret(r.address));
}
