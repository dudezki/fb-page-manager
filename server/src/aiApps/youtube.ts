import { throttle, type User } from "../auth.js";
import { blobInfo } from "../batches/media.js";
import { getBatch } from "../batches/repository.js";
import type { Page } from "../facebook/pages.js";
import { getThread, listItems, listThreads, type Thread } from "../inbox/store.js";
import { timezoneFor } from "../pageSettings.js";
import { YouTubeAskSchema } from "../routes/youtubeAsk.js";
import { youtubeOpen } from "../youtube/access.js";
import { channelNumbers } from "../youtube/analytics.js";
import { getTwin, type Visibility } from "../youtube/channels.js";
import { replyOnYouTube, syncYouTubeComments, youtubeInbox } from "../youtube/comments.js";
import { copiesOn, facebookCopy, laterState, movieOf, publicAt, sendAlone, sendLater, type Source } from "../youtube/later.js";
import { changeChannelVideo, channelVideoDetails, channelVideos, deleteChannelVideo, putThumbnail } from "../youtube/library.js";
import { cancelCopy, getCopy, retryCopy, type YouTubeAsk, type YouTubeCopy } from "../youtube/plan.js";
import { releaseCopy, sweepFiles, THUMB_MAX_BYTES } from "../youtube/upload.js";
import type { Action } from "./actions.js";
import type { ToolName } from "./catalog.js";
import { AiToolError } from "./facebook.js";
import { capLifted } from "./connections.js";
import { handOver, mediaBytes, mediaOf, type Media } from "./media.js";

/**
 * A Page's YouTube channel for AI apps. Nothing here talks to Google: it turns what an app asks for into calls to the
 * functions the app's own screens use (server/src/youtube), which check the channel, its access and the daily limits.
 *
 * What YouTube told us (titles, comments, names) is only put in a request's `message`, which is what the person reads
 * before a yes. It is dropped once the request is settled (actions.ts), so the activity log keeps none of it.
 */

const watch = (id: string) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
const SEEN_BY: Record<Visibility, string> = { private: "Private", unlisted: "Unlisted", public: "Public" };
const yesNo = (b: boolean | null) => (b === null ? "Not answered" : b ? "Yes" : "No");
const lines = (...l: (string | false | null | undefined)[]) => l.filter((x) => typeof x === "string").join("\n");

export async function connected(pageId: string) {
  if (!youtubeOpen()) throw new AiToolError("YouTube isn't switched on for this workspace.");
  const twin = await getTwin(pageId);
  if (!twin) throw new AiToolError("This Page has no YouTube channel. The person can connect one in Page Manager: Settings, the Page, YouTube.");
  if (twin.needsReconnect) throw new AiToolError("YouTube is disconnected. The person has to reconnect the channel in Page Manager: Settings, the Page, YouTube.");
  return twin;
}

// ---- Reading -------------------------------------------------------------------------------------

export async function channelInfo(pageId: string) {
  const twin = youtubeOpen() ? await getTwin(pageId) : null;
  if (!twin) return { connected: false, note: youtubeOpen() ? "This Page has no YouTube channel. The person connects one in Page Manager's Settings." : "YouTube isn't switched on for this workspace." };
  return {
    connected: true,
    needs_reconnect: twin.needsReconnect,
    channel_id: twin.id,
    title: twin.title,
    handle: twin.handle,
    can_change_videos_and_comments: twin.access.manage,
    can_read_analytics: twin.access.analytics,
    reconnecting_gives_more: twin.canGiveMore,
    settings: { visibility: twin.visibility, made_for_kids: twin.madeForKids, synthetic_media: twin.syntheticMedia, auto_sync: twin.autoSync },
  };
}

export async function insights(pageId: string, user: User) {
  await connected(pageId);
  await throttle(`youtube-numbers:${user.id}`, 120, 60);
  const n = await channelNumbers(pageId);
  const d = n.last28;
  return {
    subscribers: n.subscribers,
    total_views: n.totalViews,
    last_28_days: d && {
      subscribers_net: d.subscribers,
      views: d.views.value,
      views_change_percent: d.views.change,
      watch_minutes: d.watchMinutes.value,
      watch_minutes_change_percent: d.watchMinutes.change,
      average_view_seconds: d.averageViewSec,
      views_by_day: d.series.map((s) => ({ day: s.day, views: s.value })),
    },
    as_of: n.asOf,
    ...(n.reconnect ? { problem: "YouTube is disconnected. The person has to reconnect the channel in Page Manager's Settings." }
      : n.daysFailed ? { problem: "YouTube didn't give the last 28 days just now." }
      : n.canReconnect ? { note: "The channel hasn't given access to its analytics. Reconnecting it in Page Manager's Settings can add that." }
      : {}),
  };
}

export async function videos(pageId: string, user: User, after?: string) {
  await connected(pageId);
  await throttle(`youtube-videos:${user.id}`, 300, 60);
  const r = await channelVideos(pageId, after);
  return {
    ...(r.reconnect ? { problem: "YouTube is disconnected. The person has to reconnect the channel in Page Manager's Settings." } : {}),
    channel: r.channel && { title: r.channel.title, subscribers: r.channel.subscribers, views: r.channel.views, videos: r.channel.videos },
    videos: r.videos.map((v) => ({
      youtube_id: v.id,
      title: v.title,
      url: v.url,
      short: v.short,
      seconds: v.durationSec,
      published_at: v.publishedAt,
      visibility: v.visibility,
      goes_public_at: v.publishAt,
      state: v.state,
      views: v.views,
      likes: v.likes,
      comments: v.comments,
      facebook_video_id: v.facebook?.videoId ?? null,
    })),
    next: r.next,
  };
}

export async function video(pageId: string, user: User, id: string) {
  await connected(pageId);
  await throttle(`youtube-videos:${user.id}`, 300, 60);
  const v = await channelVideoDetails(pageId, id);
  return { youtube_id: id, url: watch(id), title: v.title, description: v.description, tags: v.tags, visibility: v.visibility, goes_public_at: v.publishAt, made_for_kids: v.madeForKids, synthetic_media: v.syntheticMedia, can_change: v.canChange };
}

/** A video on the Page, or a movie in Uploads. */
export interface Which {
  video_id?: string;
  upload_id?: string;
}
export function one(w: Which): Which {
  if (!w.video_id === !w.upload_id) throw new AiToolError("Give either `video_id` or `upload_id`.");
  return w;
}
const NO_MOVIE = "There is no such movie for this Page. Use list_uploads.";
/** A movie of this Page, or of none yet. */
export async function movieFor(pageId: string, id: string) {
  const b = await getBatch(id);
  if (!b || (b.pageId && b.pageId !== pageId)) throw new AiToolError(NO_MOVIE);
  return b;
}
const copyLine = (c: YouTubeCopy) => ({ status: c.status, title: c.title, visibility: c.visibility, goes_public_at: c.publishAt, progress: c.progress, url: c.url, note: c.note, error: c.error, on_hold: c.hold, can_stop: c.canStop });

export async function uploadStatus(pageId: string, w: Which) {
  await connected(pageId);
  if (!w.video_id && !w.upload_id)
    return { uploads: Object.entries(await copiesOn(pageId)).map(([id, c]) => ({ video_id: id, status: c.status, progress: c.progress, url: c.url })), note: "These are the Page's videos. For a movie sent to YouTube alone, ask with its upload_id." };
  one(w);
  if (w.upload_id) {
    await movieFor(pageId, w.upload_id);
    const c = await getCopy(w.upload_id);
    return { upload_id: w.upload_id, copy: c && copyLine(c) };
  }
  return videoState(pageId, w.video_id!);
}

/** One of the Page's videos: its copy on YouTube, and whether it can be sent. */
async function videoState(pageId: string, videoId: string) {
  const v = { pageId, videoId };
  const s = await laterState(v);
  return {
    video_id: videoId,
    copy: s.copy && copyLine(s.copy),
    can_send: s.canSend,
    // Asked of Facebook only when it matters: with an original kept here, that is what goes up.
    file: s.original ? "original" : s.canSend ? ((await facebookCopy(v)) ? "facebook" : null) : null,
    ...(s.canSend && !s.original ? { note: "The original is no longer kept, so Facebook's compressed copy would be sent. To send the original instead, upload it with start_upload and use its upload_id." } : {}),
  };
}

const commenter = (t: Thread) => t.personName.trim() || "Someone";

async function commentThread(pageId: string, id: string): Promise<Thread> {
  const t = await getThread(id);
  if (!t || t.pageId !== pageId || t.kind !== "comment" || t.source !== "youtube") throw new AiToolError("There is no such YouTube comment on this Page. Use youtube_get_comments.");
  return t;
}

export async function comments(pageId: string, o: { waitingOnly: boolean; limit: number }) {
  const twin = await connected(pageId);
  if (!twin.access.manage) throw new AiToolError("This channel hasn't given access to its comments. The person can reconnect it in Page Manager's Settings.");
  await syncYouTubeComments(pageId); // does nothing when that was done in the last minute
  const [all, state] = await Promise.all([listThreads(pageId, "comment", 500, ["youtube"]), youtubeInbox(pageId)]);
  return {
    comments: all
      .filter((t) => t.source === "youtube" && (!o.waitingOnly || t.needsReply))
      .slice(0, o.limit)
      .map((t) => ({ comment_id: t.id, from: commenter(t), last_text: t.snippet, last_at: t.lastActivityAt, waits_for_reply: t.needsReply, video: t.post && { youtube_id: t.post.id, title: t.post.message }, url: t.permalink })),
    ...(state?.error ? { problem: state.error } : {}),
  };
}

export async function comment(pageId: string, id: string) {
  await connected(pageId);
  const t = await commentThread(pageId, id);
  return {
    comment_id: t.id,
    video: t.post && { youtube_id: t.post.id, title: t.post.message },
    url: t.permalink,
    messages: (await listItems(t.id)).map((i) => ({ from: i.fromPage ? "channel" : i.senderName || "Someone", text: i.text, at: i.createdAt })),
  };
}

// ---- Preparing: what is checked and written down before the yes ------------------------------------

export interface CopyDetails {
  title: string;
  description: string;
  tags: string[];
  visibility: Visibility;
  made_for_kids: boolean;
  synthetic_media: boolean;
}
/** A movie goes to YouTube once: `waiting` is the plan of a post Facebook never took. */
async function notThereYet(movieId: string) {
  const c = await getCopy(movieId);
  if (c && !c.canSend && c.status !== "waiting") throw new AiToolError("This movie is already on YouTube, or on its way. Use youtube_get_upload_status.");
}
/** The copy as it will be approved, for the channel connected right now. Another channel by then is refused. */
export async function prepareCopy(pageId: string, d: CopyDetails, at?: string, movieId?: string): Promise<{ ask: YouTubeAsk; words: string }> {
  const twin = await connected(pageId);
  if (movieId) await notThereYet(movieId);
  const said = YouTubeAskSchema.safeParse({ channelId: twin.id, title: d.title, description: d.description, tags: d.tags, visibility: d.visibility, madeForKids: d.made_for_kids, syntheticMedia: d.synthetic_media });
  if (!said.success) throw new AiToolError(said.error.issues[0]!.message);
  const ask = said.data;
  const words = lines(
    `Title: ${ask.title}`,
    `YouTube channel: ${twin.title}`,
    `Who can see it: ${SEEN_BY[ask.visibility]}${at && ask.visibility === "public" ? " once the time comes. Private until then" : ""}`,
    `Made for kids: ${yesNo(ask.madeForKids)}`,
    `Realistic AI content: ${yesNo(ask.syntheticMedia)}`,
    ask.tags.length > 0 && `Tags: ${ask.tags.join(", ")}`,
    ask.description && `\n${ask.description}`,
  );
  return { ask, words };
}

/**
 * What the video will show on YouTube, said before the yes. `given`: a picture that came with this request. YouTube
 * refuses one over 2 MB: a given one is refused here, while the movie's own only means that YouTube picks a frame.
 */
export async function thumbnailLine(given: Media | undefined, own: string | null | undefined) {
  if (given) checkThumbnailSize(given.bytes);
  const info = !given && own ? await blobInfo(own) : null;
  const fits = info && ["image/jpeg", "image/png"].includes(info.contentType ?? "") && info.size <= THUMB_MAX_BYTES;
  return `Thumbnail: ${given ? "the picture shown here" : fits ? "the video's own" : info ? "a frame YouTube picks, because the video's own isn't a JPEG or PNG up to 2 MB" : "a frame YouTube picks"}`;
}

export async function prepareSend(page: Page, w: Which, d: CopyDetails, when?: string, picture?: Media) {
  one(w);
  const at = publicAt(when)?.toISOString();
  if (at && d.visibility !== "public") throw new AiToolError("A video with a set time turns public at that time, so its visibility has to be public.");
  const { ask, words } = await prepareCopy(page.id, d, at);
  const summary = `${at ? "Schedule" : "Post"} “${ask.title}” on the YouTube channel of ${page.name}${at ? ` for ${at}` : ""}`;
  const timed = at ? { scheduled_for: at } : {};
  const files = picture ? [picture] : [];
  const shown = picture ? { thumbnail_at: 0 } : {};
  if (w.upload_id) {
    const b = await movieFor(page.id, w.upload_id);
    if (["uploading", "scheduled"].includes(b.status)) throw new AiToolError("This movie is on its way to Facebook. Send it to YouTube once it is on the Page.");
    if (["published", "removed"].includes(b.status)) throw new AiToolError("This movie was already posted on Facebook. Use its video_id from get_posts instead.");
    if (!b.videoPath) throw new AiToolError("This movie has no video file yet.");
    await notThereYet(b.id);
    return { input: { upload_id: b.id, video_path: b.videoPath, ask, message: lines(words, `\n${await thumbnailLine(picture, b.thumbPath)}`, "Goes to YouTube only, not to Facebook."), ...timed, ...shown }, summary, files };
  }
  const s = await videoState(page.id, w.video_id!);
  if (!s.can_send) throw new AiToolError(s.copy ? "This video is already on YouTube, or on its way. Use youtube_get_upload_status." : "This video isn't live on Facebook, so it can't go to YouTube from there.");
  if (!s.file) throw new AiToolError("Facebook doesn't offer this video's file. Upload the original with start_upload and use its upload_id, or the person can choose it in Page Manager: Content, Published, Post to YouTube.");
  const source: Source = s.file === "original" ? "stored" : "facebook";
  return { input: { video_id: w.video_id, ask, source, message: lines(words, `\n${await thumbnailLine(picture, (await movieOf({ pageId: page.id, videoId: w.video_id! }))?.thumbPath)}`, `Sends ${source === "stored" ? "the original file" : "Facebook's compressed copy"}. Subscribers aren't notified.`), ...timed, ...shown }, summary, files };
}

const copyOf = async (pageId: string, w: Which) => {
  await connected(pageId);
  one(w);
  if (w.upload_id) await movieFor(pageId, w.upload_id);
  return getCopy(w.upload_id ?? { pageId, videoId: w.video_id! });
};
export const target = (w: Which) => (w.upload_id ? { upload_id: w.upload_id } : { video_id: w.video_id });
export async function prepareRetry(page: Page, w: Which) {
  const copy = await copyOf(page.id, w);
  if (copy?.status !== "failed") throw new AiToolError("Only an upload that failed can be tried again. Use youtube_get_upload_status.");
  return { input: { ...target(w), message: `Send “${copy.title}” to YouTube again.` }, summary: `Try a YouTube upload of ${page.name} again` };
}
export async function prepareStop(page: Page, w: Which) {
  const copy = await copyOf(page.id, w);
  if (!copy?.canStop) throw new AiToolError("There is no YouTube upload of this video that can still be stopped.");
  return { input: { ...target(w), message: `Stop sending “${copy.title}” to YouTube. YouTube keeps nothing of it.` }, summary: `Stop a YouTube upload of ${page.name}` };
}

export interface VideoPatch {
  title?: string;
  description?: string;
  tags?: string[];
  visibility?: Visibility;
  publish_at?: string | null;
  made_for_kids?: boolean;
  synthetic_media?: boolean;
}
/** Reads the video as YouTube holds it, refusing one that isn't on the channel or can't be changed from here. */
async function changeable(pageId: string, id: string) {
  await connected(pageId);
  const v = await channelVideoDetails(pageId, id);
  if (!v.canChange) throw new AiToolError("This channel was connected for uploading only. The person can reconnect it in Page Manager's Settings to change or delete videos.");
  return v;
}
export async function prepareChange(page: Page, id: string, given: VideoPatch) {
  if (Object.values(given).every((x) => x === undefined)) throw new AiToolError("Say what to change: title, description, tags, visibility, publish_at, made_for_kids or synthetic_media.");
  const at = given.publish_at ? publicAt(given.publish_at)!.toISOString() : null;
  if (at && given.visibility && given.visibility !== "private") throw new AiToolError("A video with a set time stays private until then. Leave visibility out, or set it to private.");
  const v = await changeable(page.id, id);
  if (at && v.visibility === "public") throw new AiToolError("This video is already public, so it can't get a time to go public.");
  const zone = await timezoneFor(page.id);
  const time = (iso: string) => `${new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(iso))} (${zone})`;
  const patch: VideoPatch = { ...given, ...(at ? { publish_at: at, visibility: "private" } : {}) };
  const visibility = patch.visibility ?? v.visibility;
  const message = lines(
    `Video: “${v.title}”`,
    watch(id),
    patch.title !== undefined && `New title: ${patch.title}`,
    given.visibility !== undefined && `Who can see it: ${SEEN_BY[visibility]} (now ${SEEN_BY[v.visibility]})`,
    at && `Goes public ${time(at)}, private until then${v.publishAt ? `. Now set for ${time(v.publishAt)}` : ""}`,
    patch.publish_at === null && v.publishAt && `No longer goes public ${time(v.publishAt)}`,
    visibility !== "private" && v.publishAt && `It was going public ${time(v.publishAt)}. This takes effect at once instead.`,
    patch.made_for_kids !== undefined && `Made for kids: ${yesNo(patch.made_for_kids)} (now ${yesNo(v.madeForKids)})`,
    patch.synthetic_media !== undefined && `Realistic AI content: ${yesNo(patch.synthetic_media)} (now ${yesNo(v.syntheticMedia)})`,
    patch.tags && `New tags: ${patch.tags.join(", ") || "none"}`,
    patch.description !== undefined && `New description:\n${patch.description || "(empty)"}`,
  );
  return { input: { youtube_id: id, patch, message }, summary: `Change YouTube video ${id} of ${page.name}` };
}
export async function prepareDelete(page: Page, id: string) {
  const v = await changeable(page.id, id);
  return {
    input: { youtube_id: id, message: lines(`“${v.title}”`, watch(id), "It goes from YouTube for good, with its views, likes and comments. The Facebook post stays.") },
    summary: `Delete YouTube video ${id} of ${page.name}`,
  };
}
export async function prepareThumbnail(page: Page, id: string) {
  await connected(page.id);
  const v = await channelVideoDetails(page.id, id);
  return { input: { youtube_id: id, message: lines(`New thumbnail for “${v.title}”`, watch(id)) }, summary: `Change the thumbnail of YouTube video ${id} of ${page.name}` };
}
export function checkThumbnailSize(bytes: number) {
  if (bytes > THUMB_MAX_BYTES) throw new AiToolError("YouTube takes thumbnails up to 2 MB. Use a smaller JPEG or PNG.");
}

export async function prepareCommentReply(page: Page, id: string, reply: string) {
  const twin = await connected(page.id);
  if (!twin.access.manage) throw new AiToolError("This channel hasn't given access to its comments. The person can reconnect it in Page Manager's Settings.");
  const t = await commentThread(page.id, id);
  const theirs = (await listItems(t.id)).filter((i) => !i.fromPage).at(-1);
  return {
    input: { comment_id: t.id, reply, message: lines(t.post?.message && `On “${t.post.message}”`, `${commenter(t)}: “${theirs?.text ?? t.snippet}”`, `\nReply as ${twin.title}:\n${reply}`) },
    summary: `Reply to a YouTube comment as ${page.name}’s channel: “${reply.length > 140 ? `${reply.slice(0, 139)}…` : reply}”`,
  };
}

// ---- Carrying out what was approved ----------------------------------------------------------------

type Work = (a: Action, user: User) => Promise<Record<string, unknown>>;
const id = (a: Action) => String(a.input.youtube_id);
const copy = (a: Action) => (typeof a.input.upload_id === "string" ? a.input.upload_id : { pageId: a.input.page_id, videoId: String(a.input.video_id) });
const which = (a: Action) => target(a.input as Which);
const sending = "It goes up in the background, in a few minutes or longer for a large file. youtube_get_upload_status shows how far it is.";

export const YOUTUBE_WORK: Partial<Record<ToolName, Work>> = {
  youtube_publish_video: async (a, user) => {
    const at = typeof a.input.scheduled_for === "string" ? a.input.scheduled_for : undefined;
    const ask = { ...(a.input.ask as YouTubeAsk), uncapped: await capLifted(a.connectionId) };
    const [thumb] = await mediaOf(user.workspaceId, a.input.media ?? []);
    const c = typeof a.input.upload_id === "string"
      ? await sendAlone(a.input.page_id, a.input.upload_id, String(a.input.video_path), ask, at, thumb?.path)
      : await sendLater({ pageId: a.input.page_id, videoId: String(a.input.video_id) }, ask, a.input.source as Source, undefined, at, thumb?.path);
    // The upload is written down by now and looks after the picture, so a failure here must not look like a failed upload.
    if (thumb) await handOver(thumb).catch((e: unknown) => console.error("[ai apps] file not handed over:", e instanceof Error ? e.message : e));
    return { status: c.status, ...which(a), ...(at ? { scheduled_for: at } : {}), note: sending };
  },
  youtube_retry_upload: async (a) => {
    await retryCopy(copy(a));
    return { status: "queued", ...which(a), note: sending };
  },
  youtube_cancel_upload: async (a) => {
    const { movie } = await cancelCopy(copy(a));
    // It is stopped now; a file that can't be deleted yet goes with the regular clean-up.
    if (movie) await releaseCopy(movie).catch((e: unknown) => console.warn("[ai apps] file not released:", e instanceof Error ? e.message : e));
    await sweepFiles().catch((e: unknown) => console.warn("[ai apps] files not swept:", e instanceof Error ? e.message : e));
    return { status: "stopped", ...which(a) };
  },
  youtube_update_video: async (a) => {
    const patch = a.input.patch as VideoPatch;
    // Only what was approved changes: the rest is read again, as someone may have edited it since.
    const now = await channelVideoDetails(a.input.page_id, id(a));
    await changeChannelVideo(a.input.page_id, id(a), { title: patch.title ?? now.title, description: patch.description ?? now.description, visibility: patch.visibility ?? now.visibility, tags: patch.tags, publishAt: patch.publish_at, madeForKids: patch.made_for_kids, syntheticMedia: patch.synthetic_media });
    return { status: "updated", youtube_id: id(a), permalink: watch(id(a)) };
  },
  youtube_set_thumbnail: async (a, user) => {
    const [file] = await mediaOf(user.workspaceId, a.input.media ?? []);
    if (!file) throw new AiToolError("There is no image to use.");
    await putThumbnail(a.input.page_id, id(a), await mediaBytes(file), file.mime);
    return { status: "updated", youtube_id: id(a), permalink: watch(id(a)), note: "YouTube may show the old picture for up to two hours." };
  },
  youtube_delete_video: async (a) => {
    await deleteChannelVideo(a.input.page_id, id(a));
    return { status: "deleted", youtube_id: id(a) };
  },
  youtube_reply_to_comment: async (a, user) => {
    const t = await commentThread(a.input.page_id, String(a.input.comment_id));
    await replyOnYouTube(t, String(a.input.reply), user);
    return { status: "published", comment_id: t.id, permalink: t.permalink };
  },
};
