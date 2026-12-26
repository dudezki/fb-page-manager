import type { Batch } from "../batches/repository.js";
import { one, q } from "../db.js";
import { currentUserId } from "../spend/context.js";
import { currentWorkspace } from "../workspace.js";
import { InstagramError, instagramOpen, mustBeOpen } from "./access.js";

/** What a movie's Instagram copy will be, as the person approved it, and how it is getting on. post.ts does the sending. */

export interface InstagramAsk {
  /** The account named on the screen where they said yes. */
  accountId: string;
  caption: string;
  /** Instagram shows its AI label. */
  aiGenerated: boolean;
}
export type InstagramStatus = "waiting" | "uploading" | "processing" | "done" | "failed" | "refused" | "cancelled";
export interface InstagramCopy {
  status: InstagramStatus;
  /** The account's username, without the @. */
  account: string;
  publishAt: string | null;
  /** What it waits for before anything is sent. */
  waitsFor: "facebook" | "time" | null;
  /** The Reel on Instagram, once it is up and Instagram gave its link. */
  url: string | null;
  note: string | null;
  error: string | null;
  /** "Try again" works until this time; then the stored file is deleted. */
  keepUntil: string;
  /** Nothing is sent until the Page is reconnected, or Instagram is switched back on. */
  hold: "reconnect" | "off" | null;
  canStop: boolean;
  canRetry: boolean;
}

/** Instagram's limits for a Reel. Every video goes there as a Reel. */
export const MAX_BYTES = 300 * 1024 ** 2;
export const MIN_SECONDS = 3;
export const MAX_SECONDS = 15 * 60;
export const CAPTION_MAX = 2200;
/** The stored file is kept for Instagram this long after its time at most, sent or not. */
export const KEEP_DAYS = 7;

const minutes = (s: number) => (s >= 90 ? `${Math.round(s / 60)} minutes` : `${Math.round(s)} seconds`);
/** Why Instagram can't take this movie, or null when it can. The same words show on the movie's page. */
export function unfit(b: Pick<Batch, "durationSec" | "videoBytes">): string | null {
  const tail = "Instagram takes videos from 3 seconds to 15 minutes, up to 300 MB, so it goes to Facebook only.";
  if (b.durationSec !== null && b.durationSec > MAX_SECONDS) return `This movie is ${minutes(b.durationSec)}. ${tail}`;
  if (b.durationSec !== null && b.durationSec < MIN_SECONDS) return `This movie is under 3 seconds. ${tail}`;
  if (b.videoBytes !== null && b.videoBytes > MAX_BYTES) return `This movie is ${Math.round(b.videoBytes / 1024 ** 2)} MB. ${tail}`;
  return null;
}

/**
 * True while Instagram may still need the stored file of the movie `b`: not finished, and inside its days. A round that
 * is running keeps it a little longer, so the file is never pulled away mid-send.
 */
export const NEEDS_FILE = `EXISTS (SELECT 1 FROM instagram_posts i WHERE i.batch_id = b.id AND i.status NOT IN ('done','refused','cancelled') AND (i.keep_until > now() OR i.lease_until > now()))`;
export const instagramNeedsFile = async (batchId: string) => !!(await one(`SELECT 1 FROM batches b WHERE b.id = $1 AND ${NEEDS_FILE}`, [batchId]));

export type Planned = InstagramAsk & { ref: string };
const OFF = " Turn off “Also post to Instagram” to post to Facebook only.";

/** Checked before anything goes to Facebook. `ask`: what the person approved with this very post, or null for none. */
export async function planFor(b: Batch, ask: InstagramAsk | null): Promise<Planned | null> {
  if (ask === null || !b.pageId) return null;
  mustBeOpen(409, OFF);
  const problem = unfit(b);
  if (problem) throw new InstagramError(problem.replace(", so it goes to Facebook only.", ".") + OFF, 409);
  const a = await one<{ id: string; ig_id: string; lost: boolean }>(
    "SELECT a.id, a.ig_id, (a.lost_at IS NOT NULL OR p.token_enc IS NULL) AS lost FROM instagram_accounts a JOIN pages p ON p.id = a.page_id WHERE a.page_id = $1 AND a.workspace_id = $2",
    [b.pageId, currentWorkspace()],
  );
  if (!a || a.ig_id !== ask.accountId) throw new InstagramError("This Page's Instagram account changed. Reload the page and check it.", 409);
  if (a.lost) throw new InstagramError(`The Page needs to be reconnected in Settings before it can post to Instagram.${OFF}`, 409);
  return { ...ask, ref: a.id };
}

/** Writes the plan down as the Facebook post starts. It replaces the plan of an earlier try that Facebook refused. */
export async function savePlan(b: Batch, plan: Planned | null, scheduledFor: string | null) {
  await q("DELETE FROM instagram_posts WHERE batch_id = $1 AND workspace_id = $2 AND media_id IS NULL AND NOT publishing", [b.id, currentWorkspace()]);
  if (!plan) return;
  await q(
    `INSERT INTO instagram_posts (workspace_id, account_ref, batch_id, caption, ai_generated, publish_at, approved_by, keep_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($6::timestamptz, now()) + ${KEEP_DAYS} * interval '1 day') ON CONFLICT (batch_id) DO NOTHING`,
    [currentWorkspace(), plan.ref, b.id, plan.caption, plan.aiGenerated, scheduledFor, currentUserId()],
  );
}

/** Posted early on Facebook: Instagram follows, unless its copy is already on its way. */
export const dropPublishTime = (batchId: string) =>
  q("UPDATE instagram_posts SET publish_at = NULL, next_try_at = now() WHERE batch_id = $1 AND workspace_id = $2 AND status = 'waiting' AND lease_until IS NULL", [batchId, currentWorkspace()]);

const FIND = "i.batch_id = $1 AND i.workspace_id = $2";

export async function getCopy(batchId: string): Promise<InstagramCopy | null> {
  const r = await one<Record<string, unknown>>(
    `SELECT i.*, a.username, (a.lost_at IS NOT NULL OR p.token_enc IS NULL) AS lost, b.status AS movie
     FROM instagram_posts i JOIN instagram_accounts a ON a.id = i.account_ref JOIN pages p ON p.id = a.page_id JOIN batches b ON b.id = i.batch_id WHERE ${FIND}`,
    [batchId, currentWorkspace()],
  );
  if (!r) return null;
  const status = r.status as InstagramStatus;
  const moving = ["waiting", "uploading", "processing"].includes(status);
  const publishAt = r.publish_at as Date | null;
  return {
    status,
    account: r.username as string,
    publishAt: publishAt?.toISOString() ?? null,
    waitsFor: status !== "waiting" ? null : !["published", "scheduled", "removed"].includes(r.movie as string) ? "facebook" : publishAt && publishAt.getTime() > Date.now() ? "time" : null,
    url: (r.permalink as string) ?? null,
    note: (r.note as string) ?? null,
    error: (r.error as string) ?? null,
    keepUntil: (r.keep_until as Date).toISOString(),
    hold: !moving ? null : !instagramOpen() ? "off" : r.lost ? "reconnect" : null,
    canStop: moving && !r.publishing && !r.media_id,
    canRetry: status === "failed" && !r.publishing && !r.media_id && (r.keep_until as Date).getTime() > Date.now(),
  };
}

/** Sends it again from the start. Only after a failure that surely left nothing on Instagram, while the file is still stored. */
export async function retryCopy(batchId: string) {
  mustBeOpen();
  const again = await q(
    `UPDATE instagram_posts i SET status = 'waiting', container_id = NULL, attempts = 0, next_try_at = now(), error = NULL, note = NULL, updated_at = now()
     WHERE ${FIND} AND status = 'failed' AND NOT publishing AND media_id IS NULL AND keep_until > now() AND (lease_until IS NULL OR lease_until < now()) RETURNING id`,
    [batchId, currentWorkspace()],
  );
  if (!again.length) throw new InstagramError("This can't be sent to Instagram again. Post it in the Instagram app instead.", 409);
}

/** Stops a copy that isn't published. Instagram drops an unpublished upload by itself within a day. */
export async function cancelCopy(batchId: string) {
  // The round that may be running notices before it publishes, because its claim is taken away.
  const r = await q(
    `UPDATE instagram_posts i SET status = 'cancelled', container_id = NULL, lease_id = NULL, lease_until = NULL, note = NULL, error = NULL, updated_at = now()
     WHERE ${FIND} AND status IN ('waiting','uploading','processing','failed') AND NOT publishing AND media_id IS NULL RETURNING id`,
    [batchId, currentWorkspace()],
  );
  if (!r.length) throw new InstagramError("It's too late to stop this. Delete it in the Instagram app.", 409);
}

/** Posts of the Page's account that are still to go up, for the reconnect notice in Settings. */
export async function waitingPosts(pageId: string): Promise<number> {
  const r = await one<{ n: string }>(
    "SELECT count(*) AS n FROM instagram_posts i JOIN instagram_accounts a ON a.id = i.account_ref WHERE a.page_id = $1 AND i.workspace_id = $2 AND i.status IN ('waiting','uploading','processing')",
    [pageId, currentWorkspace()],
  );
  return Number(r?.n ?? 0);
}
