import { getBatch } from "../batches/repository.js";
import { q } from "../db.js";
import { currentWorkspace } from "../workspace.js";
import { youtubeOpen } from "./access.js";
import { accessFor, getTwin } from "./channels.js";
import { imageMime, type Aspect } from "../facebook/imageModels.js";
import { artworkImage, generateChannelArtwork, getArtwork, isJpeg, listChannelArtwork, markChannelArtworkUsed, TITLED_MAX_BYTES, type ArtDirection, type Artwork, type VideoKind } from "../facebook/thumbnails.js";
import type { ArtworkRefs } from "../studio/artworkReference.js";
import { changeVideo, channelWithTotals, deleteVideo, GoogleError, heldVideo, publishTime, setThumbnail, uploadsPage, videoWords, videosById, YouTubeError, type ListedVideo, type VideoChange } from "./google.js";
import { thumbnailRefusal } from "./later.js";
import { rewriteWords, type RewriteAsk, type Rewritten } from "./words.js";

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
  await putThumbnail(pageId, videoId, jpeg, "image/jpeg");
}

/** The Page's channel, or a refusal in words. */
async function channelOf(pageId: string) {
  const twin = await getTwin(pageId);
  if (!twin || !youtubeOpen()) throw new YouTubeError("This Page has no YouTube channel.", 409);
  return twin;
}
/** The Page's channel and one of its videos, with the video's own words. Refuses a video that isn't on this channel. */
async function ownVideo(pageId: string, videoId: string) {
  const twin = await channelOf(pageId);
  if (twin.needsReconnect) throw new YouTubeError("YouTube is disconnected.", 409);
  const access = await accessFor(twin.ref);
  const words = await videoWords(access, videoId);
  if (words?.channelId !== twin.id) throw new YouTubeError("That video isn't on this channel.", 404);
  return { twin, access, words };
}

/** Takes a JPEG or PNG. The caller checks which it is. */
export async function putThumbnail(pageId: string, videoId: string, image: Buffer, mime: string): Promise<void> {
  let twin;
  try {
    const own = await ownVideo(pageId, videoId);
    twin = own.twin;
    await setThumbnail(own.access, videoId, new Blob([new Uint8Array(image)], { type: mime }));
  } catch (e) {
    throw e instanceof GoogleError ? thumbnailRefusal(e) : e;
  }
  // A note on its upload here only says why YouTube has no thumbnail of its own.
  await q("UPDATE youtube_uploads SET note = NULL WHERE workspace_id = $1 AND channel_ref = $2 AND youtube_id = $3 AND status = 'done'", [currentWorkspace(), twin.ref, videoId]);
}

// ---- Changing and deleting a channel video (needs the wider access a channel may give) ------------------

export interface ChannelVideoDetails {
  title: string;
  description: string;
  tags: string[];
  visibility: "private" | "unlisted" | "public";
  /** Private until this time, then public. */
  publishAt: string | null;
  /** The channel's own two answers. Null when YouTube holds none. */
  madeForKids: boolean | null;
  syntheticMedia: boolean | null;
  /** The channel gave the access that changing and deleting need. Without it the video can only be read. */
  canChange: boolean;
  /** Reconnecting would give that access: connecting asks Google for it, and this channel hasn't given it. False while the wider access is switched off. */
  canReconnect: boolean;
}
const NO_ACCESS = "This channel was connected for uploading only. Reconnect to change or delete videos from here.";

/** The Page's channel and one of its videos as YouTube holds it now. Refuses a video that isn't on this channel. */
async function heldOwn(pageId: string, videoId: string) {
  const twin = await channelOf(pageId);
  if (twin.needsReconnect) throw new YouTubeError("YouTube is disconnected.", 409);
  try {
    const access = await accessFor(twin.ref);
    const held = await heldVideo(access, videoId);
    if (held?.channelId !== twin.id) throw new YouTubeError("That video isn't on this channel.", 404);
    return { twin, access, held };
  } catch (e) {
    if (e instanceof GoogleError && e.lostAccess) throw new YouTubeError("YouTube is disconnected.", 409);
    return inWords(e);
  }
}
/** Google's refusal of a change, in words for the person. */
function changeRefusal(e: unknown, doing: "change" | "delete"): never {
  if (!(e instanceof GoogleError)) throw e;
  if (e.lostAccess) throw new YouTubeError("YouTube is disconnected.", 409);
  if (e.status === 404 || e.reason === "videoNotFound") throw new YouTubeError("YouTube no longer has this video.", 404);
  if (e.reason === "insufficientPermissions" || e.reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT") throw new YouTubeError(NO_ACCESS, 409);
  if (e.status === 403 && !e.outOfQuota) throw new YouTubeError(`YouTube didn't allow this ${doing}.`, 403);
  if (e.reason === "invalidPublishAt") throw new YouTubeError("YouTube didn't accept this time. A video that was ever public can't be scheduled again.", 400);
  if (e.status === 400) throw new YouTubeError(doing === "change" ? "YouTube didn't accept these words. Check the title and description." : "YouTube didn't accept this.", 400);
  return inWords(e);
}

/** What the edit drawer shows: the words and setting as YouTube holds them now, never a copy kept here. */
export async function channelVideoDetails(pageId: string, videoId: string): Promise<ChannelVideoDetails> {
  const { twin, held } = await heldOwn(pageId, videoId);
  return { title: held.title, description: held.description, tags: held.snippet.tags ?? [], visibility: held.visibility, publishAt: held.publishAt, madeForKids: held.status.selfDeclaredMadeForKids ?? null, syntheticMedia: held.status.containsSyntheticMedia ?? null, canChange: twin.access.manage, canReconnect: !twin.access.manage && twin.canGiveMore };
}

/** Changes a video on the Page's own channel. Its Facebook post, where it has one, is never touched. */
export async function changeChannelVideo(pageId: string, videoId: string, to: VideoChange): Promise<ChannelVideoDetails> {
  const { twin, access, held } = await heldOwn(pageId, videoId);
  if (!twin.access.manage) throw new YouTubeError(NO_ACCESS, 409);
  if (to.publishAt && held.visibility === "public") throw new YouTubeError("This video is already public, so it can't get a time to go public.", 409);
  try {
    await changeVideo(access, videoId, held, to);
  } catch (e) {
    return changeRefusal(e, "change");
  }
  return { title: to.title, description: to.description, tags: to.tags ?? held.snippet.tags ?? [], visibility: to.visibility, publishAt: publishTime(held, to), madeForKids: to.madeForKids ?? held.status.selfDeclaredMadeForKids ?? null, syntheticMedia: to.syntheticMedia ?? held.status.containsSyntheticMedia ?? null, canChange: true, canReconnect: false };
}

/**
 * Turns a video that waits for its time public now. Its words and answers stay as YouTube holds them at this moment.
 * One that went public by itself meanwhile is already what was asked for.
 */
export async function publishChannelVideoNow(pageId: string, videoId: string): Promise<void> {
  const { twin, access, held } = await heldOwn(pageId, videoId);
  if (held.visibility !== "public") {
    if (held.visibility !== "private" || !held.publishAt) throw new YouTubeError("This video is no longer scheduled. Reload the list.", 409);
    if (!twin.access.manage) throw new YouTubeError(NO_ACCESS, 409);
    try {
      await changeVideo(access, videoId, held, { title: held.title, description: held.description, visibility: "public" });
    } catch (e) {
      return changeRefusal(e, "change");
    }
  }
  await q("UPDATE youtube_uploads SET publish_at = NULL WHERE workspace_id = $1 AND channel_ref = $2 AND youtube_id = $3", [currentWorkspace(), twin.ref, videoId]);
}

/** AI's rewrite of a channel video's words, for the drawer to show against the old ones. Changes nothing on YouTube. */
export async function rewriteChannelVideoWords(pageId: string, videoId: string, ask: RewriteAsk, stop?: AbortSignal): Promise<Rewritten> {
  const { twin } = await heldOwn(pageId, videoId);
  if (!twin.access.manage) throw new YouTubeError(NO_ACCESS, 409);
  // Posted from here: what its uploader wrote about the movie is the best the model can know of it.
  const batchId = (await facebookTwins(twin.ref, [videoId])).get(videoId)?.batchId;
  const movie = batchId ? await getBatch(batchId).catch(() => null) : null;
  return rewriteWords(pageId, movie ? { description: movie.description, short: movie.format === "reel", seconds: movie.durationSec ?? null } : null, ask, stop);
}

/**
 * Deletes a video from the Page's own channel, for good. The Facebook post stays. What this app noted about the copy
 * goes too, so no movie keeps saying it is on YouTube; its artwork drafts are cleaned up with the others.
 */
export async function deleteChannelVideo(pageId: string, videoId: string): Promise<void> {
  const { twin, access } = await heldOwn(pageId, videoId);
  if (!twin.access.manage) throw new YouTubeError(NO_ACCESS, 409);
  try {
    await deleteVideo(access, videoId);
  } catch (e) {
    return changeRefusal(e, "delete");
  }
  await q("DELETE FROM youtube_uploads WHERE workspace_id = $1 AND channel_ref = $2 AND youtube_id = $3", [currentWorkspace(), twin.ref, videoId]);
}

// ---- AI artwork for a channel video (the same drawer as on the Facebook side) ---------------------------

const facebookId = async (ref: string, videoId: string) => (await facebookTwins(ref, [videoId])).get(videoId)?.videoId ?? null;

/** A channel video's drafts: its own, and those made on the Facebook side when the same video is on the Page. */
export async function channelArtwork(pageId: string, videoId: string): Promise<Artwork[]> {
  const twin = await channelOf(pageId);
  return listChannelArtwork(pageId, videoId, await facebookId(twin.ref, videoId));
}

/** Drafts an artwork from the title and description YouTube has for the video. */
export async function generateForChannelVideo(
  pageId: string,
  videoId: string,
  kind: VideoKind,
  userId: string,
  modelId: string,
  aspect: Aspect | undefined,
  stop: AbortSignal | undefined,
  direction: ArtDirection,
  refs: ArtworkRefs | undefined,
): Promise<Artwork> {
  let words;
  try {
    ({ words } = await ownVideo(pageId, videoId));
  } catch (e) {
    throw e instanceof GoogleError ? thumbnailRefusal(e) : e;
  }
  // Super admin only (the route checks), so the Page's daily cap doesn't apply, as on the Facebook side.
  return generateChannelArtwork({ pageId, youtubeId: videoId, title: words.title, description: words.description, kind }, userId, modelId, aspect, true, stop, direction, refs);
}

/** Makes a draft the video's thumbnail on YouTube. `titled` is the same artwork with words drawn on in the browser. */
export async function useChannelArtwork(pageId: string, videoId: string, artworkId: string, titled?: Buffer): Promise<void> {
  const twin = await channelOf(pageId);
  const a = await getArtwork(artworkId);
  const mine = !!a && a.pageId === pageId && (a.youtubeId === videoId || (a.videoId !== null && a.videoId === (await facebookId(twin.ref, videoId))));
  if (!a || !mine) throw new YouTubeError("Artwork not found.", 404);
  if (titled && (!isJpeg(titled) || titled.length > TITLED_MAX_BYTES)) throw new YouTubeError("The titled image is not a valid JPEG under 3 MB.", 400);
  const bytes = titled ?? (await artworkImage(artworkId));
  if (!bytes) throw new YouTubeError("This draft's image was cleaned up. Generate a new one.", 410);
  await putThumbnail(pageId, videoId, bytes, imageMime(bytes) ?? "image/jpeg");
  await markChannelArtworkUsed(artworkId, videoId);
}

/**
 * A channel video about to become a post on its Page. YouTube gives no file to apps, so the person uploads the video
 * themselves; this only checks whose video it is and that no post has it yet, and returns how to tie the new post to
 * it. The tie is an upload that is already done: the post shows its YouTube copy, the list shows the post, and the
 * video is never sent to YouTube a second time.
 */
export async function channelVideoForPost(pageId: string, videoId: string, userId: string) {
  const { twin, access, words } = await ownVideo(pageId, videoId);
  if ((await facebookTwins(twin.ref, [videoId])).has(videoId)) throw new YouTubeError("This video already has a post on this Page.", 409);
  let listed: ListedVideo | undefined;
  try {
    [listed] = await videosById(access, [videoId]);
  } catch (e) {
    return inWords(e);
  }
  return {
    description: words.description,
    tie: (batchId: string) =>
      q(
        `INSERT INTO youtube_uploads (workspace_id, channel_ref, batch_id, title, description, visibility, made_for_kids, synthetic_media, approved_by, status, youtube_id, last_part_sent, keep_until)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'done', $10, true, now())`,
        // The two answers are the channel's own: YouTube already has them for this video, and nothing is sent.
        [currentWorkspace(), twin.ref, batchId, words.title.slice(0, 100), words.description, listed?.visibility ?? twin.visibility, twin.madeForKids ?? false, twin.syntheticMedia ?? false, userId, videoId],
      ),
  };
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
