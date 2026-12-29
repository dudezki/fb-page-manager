import { q } from "../db.js";
import type { PlannedVideo } from "../instagram/schedule.js";

/**
 * One thing on the calendar, at the time it went out or will: a movie or a photo post made in this app, or a video already
 * on Facebook that was given a time on Instagram (instagram/schedule.ts).
 */
export interface CalendarItem {
  id: string;
  kind: "movie" | "photo" | "instagram";
  title: string;
  at: string;
  /** failed: a movie Facebook didn't take. (A photo post that fails goes back to being a draft, so it isn't here.) */
  state: "scheduled" | "sending" | "posted" | "failed";
  thumb: string | null;
  /** The start of the caption. */
  caption: string;
  /** Pictures for the hover card: up to GALLERY of a post with several photos. */
  images: string[];
  /** How many photos the post holds; 0 for a movie. */
  photos: number;
  permalink: string | null;
  /** For a movie: its video on Facebook, and whether this app still has the file. */
  movie?: { videoId: string | null; stored: boolean };
  /** For Instagram alone: the video on Facebook. */
  video?: PlannedVideo;
}

/** Photos shown of one post; the last one carries "+N" when there are more. */
const GALLERY = 5;

interface Row {
  id: string;
  kind: "movie" | "photo";
  title: string;
  caption: string;
  photos: number;
  at: Date;
  state: CalendarItem["state"];
  has_thumb: boolean;
  fb_thumb: string | null;
  version: Date;
  permalink: string | null;
  fb_video_id: string | null;
  stored: boolean;
}

/** First line of a caption or prompt: photo posts have no title of their own. */
export const firstLine = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 120) ?? "";

/** Everything on one Page from `from` up to, not including, `to`. Drafts have no time, so they stay in Posts. */
export async function calendarItems(pageId: string, from: Date, to: Date): Promise<CalendarItem[]> {
  const rows = await q<Row>(
    `SELECT * FROM (
       SELECT b.id, 'movie' AS kind, b.title, left(btrim(b.caption), 300) AS caption, 0 AS photos,
         CASE WHEN b.status = 'published' THEN COALESCE(p.published_at, b.scheduled_for, b.submitted_at)
              ELSE COALESCE(b.scheduled_for, b.submitted_at) END AS at,
         CASE b.status WHEN 'published' THEN 'posted' WHEN 'uploading' THEN 'sending' ELSE b.status END AS state,
         b.thumb_path IS NOT NULL AS has_thumb, COALESCE(fc.thumbnail_url, p.thumbnail_url) AS fb_thumb, b.updated_at AS version, b.fb_permalink AS permalink,
         b.fb_video_id, b.video_path IS NOT NULL AS stored
       FROM batches b LEFT JOIN posts p ON p.id = b.fb_video_id
         -- Read every few minutes, \`posts\` once a day: a new movie has its picture here first.
         LEFT JOIN content_copies fc ON fc.workspace_id = b.workspace_id AND fc.page_id = b.page_id AND fc.platform = 'facebook' AND fc.external_id = b.fb_video_id AND fc.gone_at IS NULL
       WHERE b.page_id = $1 AND b.status IN ('uploading','scheduled','published','failed')
       UNION ALL
       SELECT id::text, 'photo', COALESCE(NULLIF(btrim(caption), ''), prompt), left(btrim(caption), 300),
         CASE WHEN image_id IS NULL THEN 0 ELSE greatest(cardinality(image_ids), 1) END,
         CASE WHEN status = 'scheduled' THEN scheduled_for ELSE COALESCE(posted_at, created_at) END,
         status, image_id IS NOT NULL, NULL, updated_at, permalink, NULL, false
       FROM photo_posts WHERE page_id = $1 AND status IN ('scheduled','posted')
     ) x WHERE at >= $2 AND at < $3 ORDER BY at, id LIMIT 1000`,
    [pageId, from, to],
  );
  return rows.map((r) => {
    const v = `?v=${r.version.getTime()}`;
    const own = r.kind === "movie" ? `/api/batches/${encodeURIComponent(r.id)}/thumbnail${v}` : `/api/calendar/photos/${r.id}/cover${v}`;
    const thumb = r.has_thumb ? own : r.fb_thumb;
    return {
      id: r.id,
      kind: r.kind,
      title: firstLine(r.title) || (r.kind === "movie" ? "Untitled movie" : "Photo post"),
      at: r.at.toISOString(),
      state: r.state,
      thumb,
      caption: r.caption,
      // The first is the cover, so it is the same address as the thumbnail and already loaded.
      images: r.photos > 1 ? Array.from({ length: Math.min(r.photos, GALLERY) }, (_, n) => (n ? `${own}&n=${n}` : own)) : thumb ? [thumb] : [],
      photos: r.photos,
      permalink: r.permalink,
      ...(r.kind === "movie" ? { movie: { videoId: r.fb_video_id, stored: r.stored } } : {}),
    };
  });
}
