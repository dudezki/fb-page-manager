import { q } from "../db.js";
import { currentWorkspace } from "../workspace.js";
import { youtubeOpen } from "./access.js";
import { accessFor, getTwin } from "./channels.js";
import { channelWithTotals, GoogleError, setThumbnail, uploadsPage, videoChannel, videosById, YouTubeError, type ListedVideo } from "./google.js";
import { thumbnailRefusal } from "./later.js";

/**
 * What is on a Page's channel: every video it holds, posted from here or not, with YouTube's own numbers. Read from
 * YouTube each time and passed on; nothing of it is stored. Super admin only (the routes check).
 */
export interface ChannelVideo extends ListedVideo {
  url: string;
  /** The same video on this Page, when it went to YouTube from here. `batchId`: its movie in this app. */
  facebook: { videoId: string | null; batchId: string | null } | null;
}
export interface ChannelSummary {
  id: string;
  title: string;
  handle: string | null;
  subscribers: number | null;
  views: number;
  videos: number;
}
export interface ChannelVideos {
  /** Null when the Page has no channel, or YouTube is off for the workspace. */
  channel: ChannelSummary | null;
  /** Google no longer accepts the connection, or it is now for another channel. */
  reconnect: boolean;
  videos: ChannelVideo[];
  /** Where the next page starts. */
  next: string | null;
}

/** Google's fault in words for the person; a lost permission is not an error here. */
function inWords(e: unknown): never {
  if (!(e instanceof GoogleError)) throw e;
  if (e.outOfQuota) throw new YouTubeError("YouTube’s daily limit for this app is used up. Try again tomorrow.", 503);
  console.warn(JSON.stringify({ event: "youtube_read_failed", status: e.status, reason: e.reason }));
  throw new YouTubeError("Couldn’t reach YouTube. Try again.", 502);
}

export async function channelVideos(pageId: string, cursor?: string): Promise<ChannelVideos> {
  const twin = await getTwin(pageId);
  if (!twin || !youtubeOpen()) return { channel: null, reconnect: false, videos: [], next: null };
  const known: ChannelSummary = { id: twin.id, title: twin.title, handle: twin.handle, subscribers: null, views: 0, videos: 0 };
  const lost: ChannelVideos = { channel: known, reconnect: true, videos: [], next: null };
  if (twin.needsReconnect) return lost;
  try {
    const access = await accessFor(twin.ref);
    const me = await channelWithTotals(access);
    // The Google account has no channel any more, or the permission is for another one: never list a stranger's videos.
    if (me?.id !== twin.id) return lost;
    const channel: ChannelSummary = { id: me.id, title: me.title, handle: me.handle, subscribers: me.subscribers, views: me.views, videos: me.videos };
    if (!me.uploads) return { channel, reconnect: false, videos: [], next: null };
    const page = await uploadsPage(access, me.uploads, cursor);
    const list = await videosById(access, page.ids);
    const twins = await facebookTwins(twin.ref, list.map((v) => v.id));
    return {
      channel,
      reconnect: false,
      videos: list.map((v) => ({ ...v, url: `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`, facebook: twins.get(v.id) ?? null })),
      next: page.next,
    };
  } catch (e) {
    if (e instanceof GoogleError && e.lostAccess) return lost;
    if (e instanceof GoogleError && e.reason === "invalidPageToken") throw new YouTubeError("This list is out of date. Reload it.", 409);
    return inWords(e);
  }
}

/**
 * Puts a picture on any video of the Page's channel, posted from here or not. YouTube is asked first whose video it
 * is, so an id from another channel changes nothing even where the Google account could reach it.
 */
export async function setChannelThumbnail(pageId: string, videoId: string, jpeg: Buffer): Promise<void> {
  if (jpeg.length < 4 || jpeg.readUIntBE(0, 3) !== 0xffd8ff) throw new YouTubeError("That isn't a JPEG picture.", 400);
  const twin = await getTwin(pageId);
  if (!twin || !youtubeOpen()) throw new YouTubeError("This Page has no YouTube channel.", 409);
  if (twin.needsReconnect) throw new YouTubeError("YouTube is disconnected.", 409);
  try {
    const access = await accessFor(twin.ref);
    if ((await videoChannel(access, videoId)) !== twin.id) throw new YouTubeError("That video isn't on this channel.", 404);
    await setThumbnail(access, videoId, new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }));
  } catch (e) {
    throw e instanceof GoogleError ? thumbnailRefusal(e) : e;
  }
  // A note on its upload here only says why YouTube has no thumbnail of its own.
  await q("UPDATE youtube_uploads SET note = NULL WHERE workspace_id = $1 AND channel_ref = $2 AND youtube_id = $3 AND status = 'done'", [currentWorkspace(), twin.ref, videoId]);
}

/** Which of these YouTube videos went up from this Page, by YouTube's id. */
async function facebookTwins(ref: string, ids: string[]) {
  if (!ids.length) return new Map<string, { videoId: string | null; batchId: string | null }>();
  const rows = await q<{ youtube_id: string; video: string | null; batch_id: string | null }>(
    `SELECT u.youtube_id, COALESCE(u.fb_video_id, b.fb_video_id) AS video, u.batch_id
     FROM youtube_uploads u LEFT JOIN batches b ON b.id = u.batch_id AND b.workspace_id = u.workspace_id
     WHERE u.workspace_id = $1 AND u.channel_ref = $2 AND u.youtube_id = ANY($3)`,
    [currentWorkspace(), ref, ids],
  );
  return new Map(rows.map((r) => [r.youtube_id, { videoId: r.video, batchId: r.batch_id }]));
}
