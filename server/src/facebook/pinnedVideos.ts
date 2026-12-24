import { q } from "../db.js";
import { GraphError, graphGet } from "./graph.js";
import { FIELDS, friendly, ThumbError, tokenFor, toVideo, videoOnPage, type PageVideo, type Remote, type VideoKind } from "./thumbnails.js";
import { THUMBNAILS } from "./sharpThumbnail.js";

/**
 * Videos pinned to the top of Content › Published. Facebook doesn't tell apps which videos are pinned on a Page, so
 * these are this app's own and change nothing there.
 */
export interface Pin {
  videoId: string;
  kind: VideoKind;
}
const AT_ONCE = 8;

/** The Page's pins, the last pinned first. */
const pinsOf = (pageId: string, kind?: VideoKind) =>
  q<Pin>(
    `SELECT video_id AS "videoId", kind FROM pinned_videos
     WHERE page_id = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY pinned_at DESC, video_id`,
    [pageId, kind ?? null],
  );

/** One pinned video from Facebook, or null when it is no longer there (or not this Page's). */
async function pinnedVideo(pageId: string, pin: Pin, token: string): Promise<PageVideo | null> {
  // The same fields as the list, asking for less when Facebook refuses one (see listPageVideos).
  const tries = [`${FIELDS},source,${THUMBNAILS}`, `${FIELDS},source`, FIELDS];
  for (const [i, fields] of tries.entries()) {
    try {
      const v = await graphGet<Remote & { from?: { id: string } }>(pin.videoId, token, { fields: `${fields},from` });
      return v.from?.id && v.from.id !== pageId ? null : toVideo(v, pin.kind, i < 2);
    } catch (e) {
      const last = i === tries.length - 1;
      if (e instanceof GraphError && !last && (e.code === 100 || e.code === 1)) continue;
      // The pin itself is kept: Facebook gives the same answer when it only can't show a video for now.
      if (e instanceof GraphError && e.isMissing) return null;
      throw new ThumbError(friendly(e), 502);
    }
  }
  return null;
}

/**
 * The pins of one list with their videos, which may be older than the list's first page. Without a kind, only the pins:
 * "All" marks pinned videos where they stand.
 */
export async function pinnedVideos(pageId: string, kind?: VideoKind): Promise<{ pins: Pin[]; videos: PageVideo[] }> {
  const pins = await pinsOf(pageId, kind);
  if (!kind || !pins.length) return { pins, videos: [] };
  const token = await tokenFor(pageId);
  const videos: PageVideo[] = [];
  for (let i = 0; i < pins.length; i += AT_ONCE) {
    const got = await Promise.all(pins.slice(i, i + AT_ONCE).map((p) => pinnedVideo(pageId, p, token)));
    videos.push(...got.filter((v) => v !== null));
  }
  return { pins, videos };
}

export async function pinVideo(pageId: string, videoId: string, kind: VideoKind, userId: string) {
  await videoOnPage(pageId, videoId, await tokenFor(pageId));
  await q("INSERT INTO pinned_videos (page_id, kind, video_id, pinned_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [pageId, kind, videoId, userId]);
}

/** Without a kind, from both lists: that is what "Unpin" means under "All". */
export async function unpinVideo(pageId: string, videoId: string, kind?: VideoKind) {
  await q("DELETE FROM pinned_videos WHERE page_id = $1 AND video_id = $2 AND ($3::text IS NULL OR kind = $3)", [pageId, videoId, kind ?? null]);
}
