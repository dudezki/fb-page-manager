import type { CalendarItem } from "../calendar/calendar.js";
import { q } from "../db.js";
import { MAX_AHEAD_MS, MIN_LEAD_MS } from "../facebook/scheduleWindow.js";
import { currentUserId } from "../spend/context.js";
import { currentWorkspace } from "../workspace.js";
import { InstagramError, instagramOpen, mustBeOpen } from "./access.js";
import { find, KEEP_DAYS, type CopyOf, type InstagramAsk, type InstagramStatus } from "./plan.js";

/**
 * A video already on Facebook, or one for Instagram alone, that goes up at a time the person chose. Instagram has no "post later", so the
 * copy waits here (`publish_at`) and post.ts sends it then. Until that time it can be changed, sent now or cancelled.
 */

/** Why this time can't be chosen, or null. The same window as for Facebook, so there is one rule to know. */
export function timeProblem(at: Date, now = Date.now()): string | null {
  const ahead = at.getTime() - now;
  if (!Number.isFinite(ahead)) return "Pick a date and time.";
  if (ahead < MIN_LEAD_MS) return "Pick a time at least 11 minutes from now.";
  if (ahead > MAX_AHEAD_MS) return "Pick a time within the next 29 days.";
  return null;
}
/** The chosen time, checked. Null: as soon as possible. */
export function chosenTime(publishAt: string | null | undefined): Date | null {
  if (!publishAt) return null;
  const at = new Date(publishAt);
  const problem = timeProblem(at);
  if (problem) throw new InstagramError(problem, 400);
  return at;
}

/** Changes what waits for its time. `publishAt: null` sends it now; what is left out stays. */
export async function changeCopy(of: CopyOf, to: Partial<Pick<InstagramAsk, "caption" | "aiGenerated">> & { publishAt?: string | null }) {
  mustBeOpen(409);
  const at = chosenTime(to.publishAt);
  const { is, values } = find(of);
  const $ = (n: number) => `$${values.length + n}`;
  const changed = await q(
    `UPDATE instagram_posts i SET caption = COALESCE(${$(1)}, caption), ai_generated = COALESCE(${$(2)}, ai_generated),
       publish_at = CASE WHEN ${$(3)} THEN ${$(4)}::timestamptz ELSE publish_at END,
       keep_until = CASE WHEN ${$(3)} THEN COALESCE(${$(4)}::timestamptz, now()) + ${KEEP_DAYS} * interval '1 day' ELSE keep_until END,
       next_try_at = now(), approved_by = ${$(5)}, approved_at = now(), updated_at = now()
     WHERE ${is} AND (i.alone OR i.fb_video_id IS NOT NULL) AND i.status = 'waiting' AND i.publish_at > now() AND i.lease_until IS NULL RETURNING i.id`,
    [...values, to.caption ?? null, to.aiGenerated ?? null, to.publishAt !== undefined, at, currentUserId()],
  );
  if (!changed.length) throw new InstagramError("This is no longer waiting for its time, so it can't be changed. Reload the page.", 409);
}

/** What the drawer needs to show the video, without asking Facebook. */
export interface PlannedVideo {
  /** On Facebook. Null for a movie sent to Instagram alone, which `batchId` names. */
  videoId: string | null;
  /** The movie, when it was posted from here. */
  batchId: string | null;
  /** Whether Facebook has it too. */
  facebook: "posted" | "scheduled" | null;
  title: string;
  /** Its words on Facebook. */
  text: string;
  thumbnail: string | null;
  format: "reel" | "video" | null;
  durationSec: number | null;
  postedAt: string | null;
}
export interface PlannedPost {
  id: string;
  video: PlannedVideo;
  publishAt: string;
  /** Why it doesn't simply go up at its time. */
  problem: "reconnect" | "off" | "limit" | null;
}
interface Row {
  id: string; video_id: string | null; movie: string | null; status: InstagramStatus; publish_at: Date; caption: string; permalink: string | null; note: string | null; lost: boolean;
  batch_id: string | null; batch_version: Date | null; title: string | null; words: string | null; thumb: boolean; other_thumb: string | null; format: "reel" | "video" | null; duration_sec: number | null; posted_at: Date | null;
}
const rowsOf = (pageId: string, which: string, more: unknown[] = []) =>
  q<Row>(
    `SELECT i.id, i.fb_video_id AS video_id, b.status AS movie, i.status, i.publish_at, i.caption, i.permalink, i.note, (a.lost_at IS NOT NULL OR g.token_enc IS NULL) AS lost,
       i.batch_id, b.updated_at AS batch_version, COALESCE(NULLIF(btrim(b.title), ''), NULLIF(btrim(p.title), '')) AS title,
       CASE WHEN b.id IS NULL THEN p.caption ELSE concat_ws(E'\\n\\n', NULLIF(btrim(b.caption), ''), (SELECT string_agg(h, ' ') FROM jsonb_array_elements_text(b.hashtags) h)) END AS words,
       b.thumb_path IS NOT NULL AS thumb, COALESCE(fc.thumbnail_url, p.thumbnail_url, ic.thumbnail_url) AS other_thumb, COALESCE(b.format, p.format) AS format, COALESCE(b.duration_sec, p.duration_sec) AS duration_sec,
       COALESCE(p.published_at, b.scheduled_for, b.submitted_at) AS posted_at
     FROM instagram_posts i JOIN instagram_accounts a ON a.id = i.account_ref JOIN pages g ON g.id = a.page_id LEFT JOIN batches b ON b.id = i.batch_id LEFT JOIN posts p ON p.id = i.fb_video_id
       -- \`posts\` is read once a day; these every few minutes, so a new video has its picture here first. Instagram's own is the last resort.
       LEFT JOIN content_copies fc ON fc.workspace_id = i.workspace_id AND fc.page_id = i.page_id AND fc.platform = 'facebook' AND fc.external_id = i.fb_video_id AND fc.gone_at IS NULL
       LEFT JOIN content_copies ic ON ic.workspace_id = i.workspace_id AND ic.page_id = i.page_id AND ic.platform = 'instagram' AND ic.external_id = i.media_id AND ic.gone_at IS NULL
     WHERE i.workspace_id = $1 AND i.page_id = $2 AND (i.fb_video_id IS NOT NULL OR (i.alone AND i.batch_id IS NOT NULL)) AND i.publish_at IS NOT NULL AND ${which} ORDER BY i.publish_at, i.id LIMIT 500`,
    [currentWorkspace(), pageId, ...more],
  );
const firstLine = (s: string | null) => s?.split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 120);
const videoOf = (r: Row): PlannedVideo => ({
  videoId: r.video_id,
  batchId: r.batch_id,
  facebook: r.video_id || r.movie === "published" ? "posted" : r.movie === "scheduled" || r.movie === "uploading" ? "scheduled" : null,
  title: firstLine(r.title) ?? firstLine(r.words) ?? firstLine(r.caption) ?? "Reel",
  text: r.words ?? "",
  thumbnail: r.thumb ? `/api/batches/${encodeURIComponent(r.batch_id!)}/thumbnail?v=${r.batch_version!.getTime()}` : r.other_thumb,
  format: r.format,
  durationSec: r.duration_sec,
  postedAt: r.posted_at?.toISOString() ?? null,
});

/** The Page's videos that wait for their time on Instagram, on Facebook or not, soonest first. One held back past its time stays until it goes. */
export async function plannedPosts(pageId: string): Promise<PlannedPost[]> {
  const open = instagramOpen();
  return (await rowsOf(pageId, "i.status = 'waiting'")).map((r) => ({
    id: r.id,
    video: videoOf(r),
    publishAt: r.publish_at.toISOString(),
    problem: !open ? "off" : r.lost ? "reconnect" : r.note ? "limit" : null,
  }));
}

const STATE = { waiting: "scheduled", uploading: "sending", processing: "sending", done: "posted", failed: "failed", refused: "failed" } as const;
/** The same for the calendar, with those that went up. Super admin only, like everything on Instagram. */
export async function calendarPosts(pageId: string, from: Date, to: Date): Promise<CalendarItem[]> {
  return (await rowsOf(pageId, "i.status <> 'cancelled' AND i.publish_at >= $3 AND i.publish_at < $4", [from, to])).map((r) => {
    const video = videoOf(r);
    return {
      id: r.id,
      kind: "instagram",
      title: video.title,
      at: r.publish_at.toISOString(),
      state: STATE[r.status as keyof typeof STATE],
      thumb: video.thumbnail,
      caption: r.caption.trim().slice(0, 300),
      images: video.thumbnail ? [video.thumbnail] : [],
      photos: 0,
      permalink: r.permalink,
      video,
    };
  });
}
