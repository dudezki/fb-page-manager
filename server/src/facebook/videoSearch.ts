import { GraphError, graphGet } from "./graph.js";
import { THUMBNAILS } from "./sharpThumbnail.js";
import { FIELDS, friendly, ThumbError, tokenFor, toVideo, type PageVideo, type Remote, type VideoKind } from "./thumbnails.js";

/**
 * Search in older videos (Figma 79). Facebook can't search a Page's videos, so each call reads one batch, from where
 * the last one ended, and returns the videos whose title or description has every word. The browser asks again until
 * something matches, which is also how it shows progress and how Stop works.
 */
const BATCH = 100;
const SMALL_BATCH = 25; // when Facebook finds the large one too much
const AT_ONCE = 8;

/** Plain lower case letters: no accents, and the styled letters captions use (𝗯𝗼𝗹𝗱) as ordinary ones. The web app has the same (lib/search.ts). */
export const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
export const wordsOf = (q: string) => fold(q).split(/\s+/).filter(Boolean);

export interface VideoSearchBatch {
  videos: PageVideo[];
  /** Every video read, so one that is in both of Facebook's lists is counted once. */
  checked: string[];
  /** When the oldest video read was made. */
  oldest: string | null;
  next: string | null;
}

export async function searchVideos(pageId: string, kind: VideoKind, query: string, after?: string): Promise<VideoSearchBatch> {
  const words = wordsOf(query);
  if (!words.length) throw new ThumbError("Type something to search for.");
  const token = await tokenFor(pageId);
  type ListRes = { data: Remote[]; paging?: { cursors?: { after?: string }; next?: string } };
  const read = (limit: number) => graphGet<ListRes>(`${pageId}/${kind === "reel" ? "video_reels" : "videos"}`, token, { fields: "id,title,description,created_time", limit, after });
  let res: ListRes;
  try {
    // 1 is what Facebook answers when a list is too much to put together.
    res = await read(BATCH).catch((e) => (e instanceof GraphError && e.code === 1 ? read(SMALL_BATCH) : Promise.reject(e)));
  } catch (e) {
    throw new ThumbError(friendly(e), 502);
  }
  const hits = res.data.filter((v) => {
    const text = fold(`${v.title ?? ""}\n${v.description ?? ""}`);
    return words.every((w) => text.includes(w));
  });
  const videos: PageVideo[] = [];
  for (let i = 0; i < hits.length; i += AT_ONCE) videos.push(...(await Promise.all(hits.slice(i, i + AT_ONCE).map((v) => whole(v, kind, token)))));
  const times = res.data.map((v) => Date.parse(v.created_time ?? "")).filter((t) => t > 0);
  return {
    videos,
    checked: res.data.map((v) => v.id),
    oldest: times.length ? new Date(Math.min(...times)).toISOString() : null,
    next: res.paging?.next ? (res.paging.cursors?.after ?? null) : null,
  };
}

/** A match with its picture and play link, asking for less when Facebook refuses a field. What was read already is enough to list it. */
async function whole(v: Remote, kind: VideoKind, token: string): Promise<PageVideo> {
  const tries = [`${FIELDS},source,${THUMBNAILS}`, `${FIELDS},source`, FIELDS];
  for (const [i, fields] of tries.entries()) {
    try {
      return toVideo({ ...v, ...(await graphGet<Remote>(v.id, token, { fields })) }, kind, i < 2);
    } catch (e) {
      if (!(e instanceof GraphError && (e.code === 100 || e.code === 1))) break;
    }
  }
  return toVideo(v, kind);
}
