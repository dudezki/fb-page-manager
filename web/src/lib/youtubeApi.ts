import type { Sending } from "../stores/sending";
import { request, type Artwork, type ArtworkRequest } from "../api";
import type { UploadPart, UploadStart } from "../upload";

/** A Page's YouTube twin and each movie's copy there. Mirrors server/src/youtube. Super admin only. */
export type Visibility = "private" | "unlisted" | "public";
/** What every video on YouTube needs. The two answers are null until the person gives them; the app never assumes one. */
export interface YouTubeChoices {
  visibility: Visibility;
  madeForKids: boolean | null;
  syntheticMedia: boolean | null;
}
export interface Channel {
  id: string;
  title: string;
  handle: string | null;
  picture: string | null;
}
export interface Twin extends Channel, YouTubeChoices {
  autoSync: boolean;
  connectedAt: string;
  needsReconnect: boolean;
  access: ChannelAccess;
  /** Connecting again would ask Google for something this channel hasn't given. */
  canGiveMore: boolean;
}
/** What a channel allowed beyond uploading and reading. */
export interface ChannelAccess {
  /** Change and delete videos; read and answer comments. */
  manage: boolean;
  analytics: boolean;
}
export interface TwinState {
  /** YouTube is switched on for this workspace. */
  on: boolean;
  /** Connecting asks Google for the wider access too: changing and deleting videos, comments, analytics. */
  asksMore: boolean;
  /** This app's own privacy policy and terms; empty when not set up. */
  policies: { privacy: string; terms: string };
  channel: Twin | null;
  /** Chosen at Google, waiting for the person to confirm it. */
  pending: (Channel & { access: ChannelAccess }) | null;
  /** Names of the other Pages with a channel: disconnecting this one can cut them off too. */
  others: string[];
}
export interface YouTubeAsk {
  channelId: string;
  title: string;
  description: string;
  tags: string[];
  visibility: Visibility;
  madeForKids: boolean;
  syntheticMedia: boolean;
}
/** One video: a movie here, or any video on the Page. */
export type WordsFor = { pageId: string; movie?: string; video?: string };
/** What AI wrote for a video. `others` are titles to swap in; `from` is what it was written from. */
export interface SavedWords {
  title: string;
  others: string[];
  description: string;
  hashtags: string[];
  tags: string[];
  from: { title: string; text: string };
  model: string;
  costUsd: number | null;
  prompt: string;
  /** The video uses the movie's own title, caption and hashtags: of these words only the tags and other titles count. */
  follows?: true;
}
export interface WordsRequest {
  title: string;
  text: string;
  change?: string;
  /** Written for a video that keeps the movie's own words; kept at once. */
  follows?: boolean;
  /** What is in the fields. The answer then waits for keepWords instead of replacing what was kept. */
  current?: Pick<SavedWords, "title" | "description" | "hashtags" | "tags">;
}
export interface YouTubeCopy {
  status: "waiting" | "queued" | "uploading" | "processing" | "done" | "failed" | "refused" | "cancelled";
  channel: string;
  title: string;
  visibility: Visibility;
  publishAt: string | null;
  progress: number | null;
  url: string | null;
  note: string | null;
  error: string | null;
  keepUntil: string;
  /** It is on hold until the channel is connected again, or YouTube is switched back on. */
  hold: "reconnect" | "off" | null;
  canStop: boolean;
}
/** A video on Facebook, posted here or not. */
export interface Posted {
  pageId: string;
  videoId: string;
}
/** Whether that video can go to YouTube now, and from what. */
export interface LaterState {
  copy: YouTubeCopy | null;
  /** Null when the Page has none, or YouTube is off for the workspace. */
  channel: { title: string; needsReconnect: boolean } | null;
  /** The file it was posted with, while it is kept. */
  original: { bytes: number; until: string } | null;
  canSend: boolean;
}
/** One on its way to YouTube, or just ended, on any Page. */
export type CopyMark = Pick<YouTubeCopy, "status" | "progress" | "url">;

/** A video on the channel, with YouTube's own numbers. Null where YouTube gives none. */
export interface ChannelVideo {
  id: string;
  title: string;
  thumbnail: string | null;
  /** A sharper picture where YouTube has one. */
  thumbnailLarge: string | null;
  durationSec: number | null;
  /** Width over height, where YouTube says. */
  aspect: number | null;
  /** Up to three minutes and square or upright: YouTube's own rule, since its API doesn't say. */
  short: boolean;
  /** It may be played inside another site. */
  embeddable: boolean;
  publishedAt: string | null;
  visibility: Visibility;
  /** Private until this time, then public. */
  publishAt: string | null;
  state: "ready" | "working" | "failed" | "rejected";
  views: number | null;
  likes: number | null;
  comments: number | null;
  url: string;
  /** The same video on this Page, when it went to YouTube from here. */
  facebook: { videoId: string | null; batchId: string | null } | null;
}
/** A figure, and how it moved against the 28 days before, in percent; null with nothing to compare with. */
export interface Moved {
  value: number;
  change: number | null;
}
export interface ChannelNumbers {
  channel: { title: string } | null;
  reconnect: boolean;
  subscribers: number | null;
  /** Every view the channel ever had. */
  totalViews: number;
  /** Null without the analytics permission, or before YouTube has counted a day. The 28 days end at the newest day YouTube has counted. */
  last28: { subscribers: number; views: Moved; watchMinutes: Moved; averageViewSec: number | null; series: { day: string; value: number }[] } | null;
  /** The analytics permission is missing and a reconnect would give it. */
  canReconnect: boolean;
  /** YouTube gave the totals but refused the 28 days it was asked for. */
  daysFailed: boolean;
  asOf: string | null;
}
/** AI's rewrite of a channel video's words, with what it cost. */
export interface RewrittenWords {
  title: string;
  description: string;
  hashtags: string[];
  tags: string[];
  model: string;
  costUsd: number | null;
  prompt: string;
}
export interface ChannelVideoDetails {
  title: string;
  description: string;
  tags: string[];
  visibility: Visibility;
  /** Private until this time, then public. */
  publishAt: string | null;
  /** The channel gave the access that changing and deleting need. */
  canChange: boolean;
  /** Reconnecting would give that access. False while the wider access is switched off for the app. */
  canReconnect: boolean;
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
  channel: ChannelSummary | null;
  reconnect: boolean;
  videos: ChannelVideo[];
  next: string | null;
}

const page = (id: string, path = "") => `/api/pages/${encodeURIComponent(id)}/youtube${path}`;
const movie = (id: string, path = "") => `/api/batches/${encodeURIComponent(id)}/youtube${path}`;
const video = (v: Posted, path = "") => `/api/pages/${encodeURIComponent(v.pageId)}/videos/${encodeURIComponent(v.videoId)}/youtube${path}`;
export const youtubeApi = {
  get: (pageId: string) => request<TwinState>("GET", page(pageId)),
  connect: (pageId: string) => request<{ url: string }>("POST", page(pageId, "/connect"), { agreed: true }),
  confirm: (pageId: string, channelId: string) => request<TwinState>("POST", page(pageId, "/confirm"), { channelId }),
  dropPending: (pageId: string) => request<TwinState>("DELETE", page(pageId, "/pending")),
  save: (pageId: string, channelId: string, s: YouTubeChoices & { autoSync: boolean; agreed?: boolean }) => request<TwinState>("PUT", page(pageId), { channelId, ...s }),
  disconnect: (pageId: string) => request<TwinState & { toldGoogle: boolean }>("DELETE", page(pageId)),
  copy: (batchId: string) => request<{ copy: YouTubeCopy | null }>("GET", movie(batchId)),
  retry: (batchId: string) => request<{ copy: YouTubeCopy }>("POST", movie(batchId, "/retry"), {}),
  cancel: (batchId: string) => request<{ copy: YouTubeCopy }>("DELETE", movie(batchId)),
  uploads: () => request<{ uploads: Sending[] }>("GET", "/api/youtube/uploads"),
  /** By Facebook's video id. */
  /** The channel's numbers for Home's YouTube band. */
  numbers: (pageId: string) => request<ChannelNumbers>("GET", page(pageId, "/numbers")),
  /** Every video on the Page's channel, a page at a time. */
  videos: (pageId: string, cursor?: string) => request<ChannelVideos>("GET", page(pageId, `/videos${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`)),
  /** One video's words and setting as YouTube holds them now, and whether this channel may change them. */
  video: (pageId: string, videoId: string) => request<ChannelVideoDetails>("GET", page(pageId, `/videos/${encodeURIComponent(videoId)}`)),
  changeVideo: (pageId: string, videoId: string, to: Pick<ChannelVideoDetails, "title" | "description" | "visibility" | "tags">) => request<ChannelVideoDetails>("PUT", page(pageId, `/videos/${encodeURIComponent(videoId)}`), to),
  /** Public now instead of at its time. Its words stay. */
  publishNow: (pageId: string, videoId: string) => request<{ ok: true }>("POST", page(pageId, `/videos/${encodeURIComponent(videoId)}/publish`), {}),
  /** AI's rewrite of the video's words for search: a draft. Nothing changes on YouTube. */
  rewriteVideo: (pageId: string, videoId: string, now: { title: string; description: string; hashtags: string[]; tags: string[]; tell?: string }, signal: AbortSignal) =>
    request<{ words: RewrittenWords }>("POST", page(pageId, `/videos/${encodeURIComponent(videoId)}/words`), now, signal),
  /** For good, on YouTube only. */
  deleteVideo: (pageId: string, videoId: string) => request<{ ok: true }>("DELETE", page(pageId, `/videos/${encodeURIComponent(videoId)}`)),
  /** A new thumbnail for any video on the Page's channel, posted from here or not. */
  videoThumbnail: (pageId: string, videoId: string, jpeg: string) => request<{ ok: true }>("POST", page(pageId, `/videos/${encodeURIComponent(videoId)}/thumbnail`), { jpeg }),
  /** AI artwork for a video on the channel: its own drafts, and those made for the same video on Facebook. */
  videoArtwork: (pageId: string, videoId: string) => request<{ artwork: Artwork[] }>("GET", page(pageId, `/videos/${encodeURIComponent(videoId)}/artwork`)),
  generateVideoArtwork: (pageId: string, videoId: string, kind: "video" | "reel", body: ArtworkRequest, signal?: AbortSignal) =>
    request<{ artwork: Artwork }>("POST", page(pageId, `/videos/${encodeURIComponent(videoId)}/artwork`), { kind, ...body }, signal),
  useVideoArtwork: (pageId: string, videoId: string, artworkId: string, titledJpeg?: string) =>
    request<{ ok: true }>("POST", page(pageId, `/videos/${encodeURIComponent(videoId)}/artwork/${encodeURIComponent(artworkId)}/use`), titledJpeg ? { titledJpeg } : {}),
  words: ({ pageId, ...which }: WordsFor) => request<{ words: SavedWords | null }>("GET", page(pageId, `/words?${new URLSearchParams(which)}`)),
  writeWords: ({ pageId, ...which }: WordsFor, body: WordsRequest, signal: AbortSignal) => request<{ words: SavedWords }>("POST", page(pageId, "/words"), { ...which, ...body }, signal),
  keepWords: ({ pageId, ...which }: WordsFor) => request<{ ok: true }>("POST", page(pageId, "/words/keep"), which),
  /** Whether the video uses the movie's own words on YouTube, or the ones kept for it. */
  followWords: ({ pageId, ...which }: WordsFor, follows: boolean) => request<{ ok: true }>("PUT", page(pageId, "/words/follows"), { ...which, follows }),
  copies: (pageId: string) => request<{ canSend: boolean; reconnect: boolean; copies: Record<string, CopyMark> }>("GET", page(pageId, "/copies")),
  later: (v: Posted) => request<LaterState>("GET", video(v)),
  facebookFile: (v: Posted) => request<{ file: { bytes: number } | null }>("GET", video(v, "/facebook-file")),
  send: (v: Posted, body: YouTubeAsk & { source: "stored" | "facebook" | "upload"; file?: string; /** Uploaded now as private; YouTube turns it public then. */ publishAt?: string }) => request<LaterState>("POST", video(v), body),
  retryVideo: (v: Posted) => request<LaterState>("POST", video(v, "/retry"), {}),
  cancelVideo: (v: Posted) => request<LaterState>("DELETE", video(v)),
  /** The same JPEG Facebook got, as base64. */
  thumbnail: (v: Posted, jpeg: string) => request<{ ok: true }>("POST", video(v, "/thumbnail"), { jpeg }),
  startFile: (v: Posted, f: { name: string; size: number; contentType: string }) => request<UploadStart & { key: string }>("POST", video(v, "/file"), f),
  finishFile: (v: Posted, key: string, parts: UploadPart[]) => request<{ ok: true }>("POST", video(v, "/file/complete"), { key, parts }),
  dropFile: (v: Posted, key: string) => request<{ ok: true }>("POST", video(v, "/file/drop"), { key }),
};

export const VISIBILITIES = [
  { value: "private", label: "Private" },
  { value: "unlisted", label: "Unlisted" },
  { value: "public", label: "Public" },
] as const satisfies readonly { value: Visibility; label: string }[];
export const visibilityName = (v: Visibility) => VISIBILITIES.find((x) => x.value === v)!.label;
export const channelUrl = (c: Channel) => `https://www.youtube.com/channel/${encodeURIComponent(c.id)}`;

export const TITLE_MAX = 100;
export const DESCRIPTION_MAX_BYTES = 5000;
export const TAGS_MAX = 500;
const TAG_MAX = 100;
/** With more than this, YouTube ignores them all. */
export const HASHTAGS_MAX = 60;
/** YouTube counts the space between tags, and two quotation marks around a tag that has a space. */
export const tagsLength = (tags: string[]) => tags.reduce((n, t) => n + [...t].length + (t.includes(" ") ? 2 : 0), Math.max(0, tags.length - 1));
/** YouTube drops tags of one character, and those over 100. */
export function cleanTag(text: string): string | null {
  const t = text.replace(/[#<>"]/g, "").replace(/\s+/g, " ").trim();
  return t.length > 1 && [...t].length <= TAG_MAX ? t : null;
}
export function cleanHashtag(text: string): string | null {
  const t = text.replace(/[^\p{L}\p{N}_]/gu, "");
  return t ? `#${t}` : null;
}
export const bytesOf = (s: string) => new TextEncoder().encode(s).length;
/** What is still missing before a video can go up. The server checks the same. */
export function askProblem(title: string, description: string, choices: YouTubeChoices): string | null {
  if (!title.trim()) return "Give the YouTube video a title.";
  if ([...title.trim()].length > TITLE_MAX) return `The YouTube title is over ${TITLE_MAX} characters.`;
  if (bytesOf(description.trim()) > DESCRIPTION_MAX_BYTES) return "The YouTube description is too long.";
  if (/[<>]/.test(title + description)) return "YouTube doesn't take < or > in the title or description.";
  if (choices.madeForKids === null || choices.syntheticMedia === null) return "Answer both YouTube questions.";
  return null;
}
/** A movie's title and caption as YouTube takes them: a suggestion the person sees and can change before posting. */
export function forYouTube(title: string, text: string) {
  const plain = (s: string) => s.replace(/[<>]/g, "").trim();
  let description = plain(text);
  if (bytesOf(description) > DESCRIPTION_MAX_BYTES) description = new TextDecoder().decode(new TextEncoder().encode(description).subarray(0, DESCRIPTION_MAX_BYTES)).replace(/\uFFFD+$/, "");
  return { title: [...plain(title)].slice(0, TITLE_MAX).join("").trim(), description };
}
