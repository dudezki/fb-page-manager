import type { Batch } from "../batches/repository.js";
import { one, q } from "../db.js";
import { currentUserId } from "../spend/context.js";
import { currentWorkspace } from "../workspace.js";
import { InstagramError, instagramOpen, mustBeOpen, openWorkspaces } from "./access.js";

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
  /** Why it ended, or why the last try failed while it waits for the next. */
  error: string | null;
  /** 0 to 1 while the file is on its way. Instagram doesn't say how far its own preparing is. */
  progress: number | null;
  /** When it is tried again after a failed try. */
  retryAt: string | null;
  /** "Try again" works until this time; then the stored file is deleted. */
  keepUntil: string;
  /** Nothing is sent until the Page is reconnected, or Instagram is switched back on. */
  hold: "reconnect" | "off" | null;
  canStop: boolean;
  canRetry: boolean;
  /** It ended without a Reel on Instagram, so the person may send it afresh. */
  canSend: boolean;
  /** Sent for a video already on Facebook, rather than together with its Facebook post. */
  later: boolean;
  /** On Instagram without a post on Facebook. */
  alone: boolean;
  /** The Page whose account it goes to: a movie may have been given another Page since. */
  pageId: string;
  /** How many photos it has; 0 for a Reel. */
  photos: number;
  /** It waits for its time, so its words and time can still change. */
  canChange: boolean;
  caption: string;
  aiGenerated: boolean;
  source: "stored" | "facebook" | "upload";
  /** Facebook gives no file for it, so only the original can go. */
  needsOriginal: boolean;
}
/** Facebook's copy was chosen, and there is none when its time comes. */
export const NOT_ON_FACEBOOK = "Not posted: Facebook no longer has this video.";
export const ANOTHER_VIDEO = "Not posted: the movie got another video after this was approved.";
export const NO_FACEBOOK_FILE = "Not posted: Facebook doesn't offer this video's file.";

/** Instagram's limits for a Reel. Every video goes there as a Reel. */
export const MAX_BYTES = 300 * 1024 ** 2;
export const MIN_SECONDS = 3;
export const MAX_SECONDS = 15 * 60;
export const CAPTION_MAX = 2200;
/** The stored file is kept for Instagram this long after its time at most, sent or not. */
export const KEEP_DAYS = 7;

const minutes = (s: number) => (s >= 90 ? `${Math.round(s / 60)} minutes` : `${Math.round(s)} seconds`);
type Measures = Pick<Batch, "durationSec" | "videoBytes">;
/** Why Instagram can't take this movie, or null when it can. The same words show on the movie's page. */
export function unfit(b: Measures): string | null {
  const tail = "Instagram takes videos from 3 seconds to 15 minutes, up to 300 MB, so it goes to Facebook only.";
  if (b.durationSec !== null && b.durationSec > MAX_SECONDS) return `This movie is ${minutes(b.durationSec)}. ${tail}`;
  if (b.durationSec !== null && b.durationSec < MIN_SECONDS) return `This movie is under 3 seconds. ${tail}`;
  if (b.videoBytes !== null && b.videoBytes > MAX_BYTES) return `This movie is ${Math.round(b.videoBytes / 1024 ** 2)} MB. ${tail}`;
  return null;
}

/** The same for a video that is already on Facebook. */
export function unfitLater(b: Measures): string | null {
  const tail = "Instagram takes 3 seconds to 15 minutes, up to 300 MB.";
  if (b.durationSec !== null && b.durationSec > MAX_SECONDS) return `This video is ${minutes(b.durationSec)}. ${tail}`;
  if (b.durationSec !== null && b.durationSec < MIN_SECONDS) return `This video is under 3 seconds. ${tail}`;
  if (b.videoBytes !== null && b.videoBytes > MAX_BYTES) return `This video is ${Math.round(b.videoBytes / 1024 ** 2)} MB. ${tail}`;
  return null;
}

/**
 * True while Instagram may still need the stored file of the movie `b`: not finished, and inside its days. A round that
 * is running keeps it a little longer, so the file is never pulled away mid-send.
 */
export const NEEDS_FILE = `EXISTS (SELECT 1 FROM instagram_posts i WHERE i.batch_id = b.id AND i.source = 'stored' AND i.status NOT IN ('done','refused','cancelled') AND (i.keep_until > now() OR i.lease_until > now()))`;
/** When the 7 days in which the original of the posted movie `b` waits for a later yes to Instagram are over. */
const KEPT_UNTIL = `COALESCE(b.scheduled_for, b.submitted_at) + ${KEEP_DAYS} * interval '1 day'`;
/**
 * True while a posted movie that didn't go to Instagram keeps its original, so it can still go there in full quality. Only
 * one Instagram can take, on a Page with an account, where Instagram is open: `workspaces` is the query's parameter with
 * openWorkspaces().
 */
const waitsForYes = (workspaces: string) => `(b.status IN ('published','scheduled') AND ${KEPT_UNTIL} > now() AND NOT EXISTS (SELECT 1 FROM instagram_posts i WHERE i.batch_id = b.id)
  AND COALESCE(b.duration_sec, ${MIN_SECONDS}) BETWEEN ${MIN_SECONDS} AND ${MAX_SECONDS} AND COALESCE(b.video_bytes, 0) <= ${MAX_BYTES}
  AND EXISTS (SELECT 1 FROM instagram_accounts a WHERE a.page_id = b.page_id AND ('*' = ANY(${workspaces}::text[]) OR a.workspace_id::text = ANY(${workspaces}::text[]))))`;
/** Whether the stored file of the movie `b` stays, now or for later. */
export const keepsFile = (workspaces: string) => `(${NEEDS_FILE} OR ${waitsForYes(workspaces)})`;
export const instagramNeedsFile = async (batchId: string) => !!(await one(`SELECT 1 FROM batches b WHERE b.id = $1 AND ${keepsFile("$2")}`, [batchId, openWorkspaces()]));
/** The original of a posted movie, while it is kept for a later yes. */
export const waitingOriginal = (batchId: string) =>
  one<{ bytes: string; until: Date }>(`SELECT b.video_bytes AS bytes, ${KEPT_UNTIL} AS until FROM batches b WHERE b.id = $1 AND b.workspace_id = $2 AND b.status = 'published' AND b.video_path IS NOT NULL AND ${KEPT_UNTIL} > now()`, [batchId, currentWorkspace()]);

/** Whose copy is meant: a movie's by its id, that of any video on a Page, or photos by the post's own id. */
export type CopyOf = string | { pageId: string; videoId: string } | { pageId: string; photoPostId: string };
/** Finds the copy `i`. $1 and $3 say which, $2 is the workspace; `values` holds them in that order. */
export function find(of: CopyOf) {
  if (typeof of === "string") return { is: "i.batch_id = $1 AND i.workspace_id = $2", values: [of, currentWorkspace()] };
  if ("photoPostId" in of) return { is: "i.id::text = $1 AND i.workspace_id = $2 AND i.page_id = $3 AND i.photos IS NOT NULL", values: [of.photoPostId, currentWorkspace(), of.pageId] };
  return {
    is: "i.workspace_id = $2 AND ((i.page_id = $3 AND i.fb_video_id = $1) OR i.batch_id IN (SELECT id FROM batches WHERE fb_video_id = $1 AND page_id = $3 AND workspace_id = $2))",
    values: [of.videoId, currentWorkspace(), of.pageId],
  };
}
/** It ended without a Reel on Instagram, and surely so: sending it afresh can't make a second one. */
export const MAY_SEND_AFRESH = "(i.status IN ('failed','refused','cancelled') AND i.media_id IS NULL AND NOT i.publishing AND (i.lease_until IS NULL OR i.lease_until < now()))";

export type Planned = InstagramAsk & { ref: string };
const OFF = " Turn off “Also post to Instagram” to post to Facebook only.";

/** Checked before anything goes to Facebook. `ask`: what the person approved with this very post, or null for none. */
export async function planFor(b: Batch, ask: InstagramAsk | null): Promise<Planned | null> {
  if (ask === null || !b.pageId) return null;
  mustBeOpen(409, OFF);
  if (await one(`SELECT 1 FROM instagram_posts i WHERE i.batch_id = $1 AND i.workspace_id = $2 AND i.alone AND NOT ${MAY_SEND_AFRESH}`, [b.id, currentWorkspace()])) throw new InstagramError(`This movie already went to Instagram, or is on its way.${OFF}`, 409);
  const problem = unfit(b);
  if (problem) throw new InstagramError(problem.replace(", so it goes to Facebook only.", ".") + OFF, 409);
  return { ...ask, ref: await accountFor(b.pageId, ask, OFF) };
}
/** The Page's account, if it is still the one the person saw. */
export async function accountFor(pageId: string, ask: InstagramAsk, more = ""): Promise<string> {
  const a = await one<{ id: string; ig_id: string; lost: boolean }>(
    "SELECT a.id, a.ig_id, (a.lost_at IS NOT NULL OR p.token_enc IS NULL) AS lost FROM instagram_accounts a JOIN pages p ON p.id = a.page_id WHERE a.page_id = $1 AND a.workspace_id = $2",
    [pageId, currentWorkspace()],
  );
  if (!a || a.ig_id !== ask.accountId) throw new InstagramError("This Page's Instagram account changed. Reload the page and check it.", 409);
  if (a.lost) throw new InstagramError(`The Page needs to be reconnected in Settings before it can post to Instagram.${more}`, 409);
  return a.id;
}

/**
 * Writes the plan down as the Facebook post starts. It replaces the plan of an earlier try that Facebook refused, never a
 * post on Instagram alone that is under way or up.
 */
export async function savePlan(b: Batch, plan: Planned | null, scheduledFor: string | null) {
  await q("DELETE FROM instagram_posts WHERE batch_id = $1 AND workspace_id = $2 AND media_id IS NULL AND NOT publishing AND (NOT alone OR status IN ('failed','refused','cancelled'))", [b.id, currentWorkspace()]);
  if (!plan) return;
  await q(
    `INSERT INTO instagram_posts (workspace_id, account_ref, batch_id, caption, ai_generated, publish_at, approved_by, keep_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($6::timestamptz, now()) + ${KEEP_DAYS} * interval '1 day') ON CONFLICT (batch_id) DO NOTHING`,
    [currentWorkspace(), plan.ref, b.id, plan.caption, plan.aiGenerated, scheduledFor, currentUserId()],
  );
}

/** Posted early on Facebook: Instagram follows, unless its copy is already on its way. */
export const dropPublishTime = (batchId: string) =>
  q("UPDATE instagram_posts SET publish_at = NULL, next_try_at = now() WHERE batch_id = $1 AND workspace_id = $2 AND NOT alone AND status = 'waiting' AND lease_until IS NULL", [batchId, currentWorkspace()]);

export async function getCopy(of: CopyOf): Promise<InstagramCopy | null> {
  const { is, values } = find(of);
  const r = await one<Record<string, unknown>>(
    `SELECT i.*, a.username, a.page_id AS account_page, (a.lost_at IS NOT NULL OR p.token_enc IS NULL) AS lost, b.status AS movie, ${MAY_SEND_AFRESH} AS afresh
     FROM instagram_posts i JOIN instagram_accounts a ON a.id = i.account_ref JOIN pages p ON p.id = a.page_id LEFT JOIN batches b ON b.id = i.batch_id WHERE ${is}`,
    values,
  );
  if (!r) return null;
  const status = r.status as InstagramStatus;
  const moving = ["waiting", "uploading", "processing"].includes(status);
  const publishAt = r.publish_at as Date | null;
  return {
    status,
    account: r.username as string,
    publishAt: publishAt?.toISOString() ?? null,
    waitsFor: status !== "waiting" ? null : r.batch_id && !r.alone && !["published", "scheduled", "removed"].includes(r.movie as string) ? "facebook" : publishAt && publishAt.getTime() > Date.now() ? "time" : null,
    url: (r.permalink as string) ?? null,
    note: (r.note as string) ?? null,
    error: (r.error as string) ?? null,
    progress: status === "uploading" ? ((r.progress as number) ?? 0) : null,
    retryAt: status === "waiting" && r.error ? (r.next_try_at as Date).toISOString() : null,
    keepUntil: (r.keep_until as Date).toISOString(),
    hold: !moving ? null : !instagramOpen() ? "off" : r.lost ? "reconnect" : null,
    canStop: moving && !r.publishing && !r.media_id,
    canRetry: status === "failed" && !r.publishing && !r.media_id && (r.keep_until as Date).getTime() > Date.now(),
    canSend: r.afresh as boolean,
    later: r.fb_video_id !== null,
    alone: r.alone as boolean,
    pageId: r.account_page as string,
    photos: (r.photos as unknown[] | null)?.length ?? 0,
    canChange: status === "waiting" && (r.fb_video_id !== null || r.alone === true) && !!publishAt && publishAt.getTime() > Date.now() && !r.lease_until,
    caption: r.caption as string,
    aiGenerated: r.ai_generated as boolean,
    source: r.source as InstagramCopy["source"],
    needsOriginal: r.error === NO_FACEBOOK_FILE || r.error === NOT_ON_FACEBOOK,
  };
}

/** Sends it again from the start. Only after a failure that surely left nothing on Instagram, while the file is still stored. */
export async function retryCopy(of: CopyOf) {
  mustBeOpen();
  const { is, values } = find(of);
  const again = await q(
    `UPDATE instagram_posts i SET status = 'waiting', container_id = NULL, attempts = 0, next_try_at = now(), error = NULL, note = NULL, updated_at = now()
     WHERE ${is} AND status = 'failed' AND NOT publishing AND media_id IS NULL AND keep_until > now() AND (lease_until IS NULL OR lease_until < now()) RETURNING id`,
    values,
  );
  if (!again.length) throw new InstagramError("This can't be sent to Instagram again. Post it in the Instagram app instead.", 409);
}

/** Stops a copy that isn't published. Instagram drops an unpublished upload by itself within a day. */
export async function cancelCopy(of: CopyOf): Promise<{ movie: string | null }> {
  const { is, values } = find(of);
  // The round that may be running notices before it publishes, because its claim is taken away.
  const r = await one<{ movie: string | null }>(
    `UPDATE instagram_posts i SET status = 'cancelled', container_id = NULL, lease_id = NULL, lease_until = NULL, note = NULL, error = NULL, updated_at = now()
     WHERE ${is} AND status IN ('waiting','uploading','processing','failed') AND NOT publishing AND media_id IS NULL RETURNING i.batch_id AS movie`,
    values,
  );
  if (!r) throw new InstagramError("It's too late to stop this. Delete it in the Instagram app.", 409);
  return r;
}

/** Posts of the Page's account that are still to go up, for the reconnect notice in Settings. */
export async function waitingPosts(pageId: string): Promise<number> {
  const r = await one<{ n: string }>(
    "SELECT count(*) AS n FROM instagram_posts i JOIN instagram_accounts a ON a.id = i.account_ref WHERE a.page_id = $1 AND i.workspace_id = $2 AND i.status IN ('waiting','uploading','processing')",
    [pageId, currentWorkspace()],
  );
  return Number(r?.n ?? 0);
}
