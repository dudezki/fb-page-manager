import type { Sending } from "../stores/sending";
import { request, type Slots } from "../api";
import type { UploadPart, UploadStart } from "../upload";

/** A Page's Instagram account. Mirrors server/src/instagram. Super admin only. */
export interface InstagramAccount {
  id: string;
  username: string;
  name: string | null;
  pictureUrl: string | null;
  followers: number | null;
  /** Posts made through apps in the last 24 hours and the most Instagram allows. Null when the Page's token can't post there. */
  posts: { used: number; limit: number } | null;
}
export interface LinkedAccount extends InstagramAccount {
  connectedAt: string;
  connectedBy: string | null;
  needsReconnect: boolean;
  lostReason: string | null;
  /** "Are your movies made or changed with AI?" Null until answered. */
  aiGenerated: boolean | null;
  /** "Also post to Instagram" starts on for each new movie. */
  autoSync: boolean;
}
/** What Facebook answered when asked for the Page's Instagram account. */
export type Lookup =
  | { outcome: "found"; account: InstagramAccount }
  | { outcome: "none" }
  | { outcome: "permission"; message: string }
  | { outcome: "token" }
  | { outcome: "failed"; message: string };
export interface InstagramState {
  /** Instagram is switched on for this workspace. */
  on: boolean;
  /** This app's own privacy policy and terms; empty when not set up. */
  policies: { privacy: string; terms: string };
  account: LinkedAccount | null;
  /** Posts of this account that are still to go up. */
  waiting: number;
}

/** What the person approves with a Facebook post, for its copy on Instagram. */
export interface InstagramAsk {
  accountId: string;
  caption: string;
  aiGenerated: boolean;
}
export interface InstagramChange {
  caption?: string;
  aiGenerated?: boolean;
  publishAt?: string | null;
}
export interface InstagramCopy {
  status: "waiting" | "uploading" | "processing" | "done" | "failed" | "refused" | "cancelled";
  /** The account's username, without the @. */
  account: string;
  publishAt: string | null;
  waitsFor: "facebook" | "time" | null;
  url: string | null;
  note: string | null;
  /** Why it ended, or why the last try failed while it waits for `retryAt`. */
  error: string | null;
  /** 0 to 1 while it uploads. */
  progress: number | null;
  retryAt: string | null;
  keepUntil: string;
  hold: "reconnect" | "off" | null;
  canStop: boolean;
  canRetry: boolean;
  /** It ended without a Reel, so it may be sent afresh. */
  canSend: boolean;
  /** Sent for a video already on Facebook, rather than together with its Facebook post. */
  later: boolean;
  /** Sent there without a post on Facebook, through an AI app. */
  alone: boolean;
  /** The Page whose account it goes to. */
  pageId: string;
  /** It waits for its time, so its words and time can still change. */
  canChange: boolean;
  caption: string;
  aiGenerated: boolean;
  source: "stored" | "facebook" | "upload";
  /** Facebook has no file for it any more, so only the original can go. */
  needsOriginal: boolean;
}
/** A video that was given a time of its own on Instagram. Mirrors server/src/instagram/schedule.ts. */
export interface PlannedVideo {
  /** On Facebook. Null for a movie sent to Instagram alone, which `batchId` names. */
  videoId: string | null;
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
  problem: "reconnect" | "off" | "limit" | null;
}
/** Where a planned video is looked at and changed: its movie's page, or the drawer over Content › Scheduled. */
export const plannedPage = (v: PlannedVideo) => (v.batchId ? { name: "batch", params: { id: v.batchId } } : { name: "content-scheduled", query: { instagram: v.videoId! } });
/** A video on Facebook, posted here or not. */
export interface Posted {
  pageId: string;
  videoId: string;
}
/** A movie here, for its Reel on Instagram alone. */
export interface OfMovie {
  pageId: string;
  movieId: string;
}
export interface InstagramLater {
  copy: InstagramCopy | null;
  account: { id: string; username: string; needsReconnect: boolean; aiGenerated: boolean | null } | null;
  /** The original, while it is kept here. */
  original: { bytes: number; until: string } | null;
  /** Why Instagram can't take it. */
  unfit: string | null;
  canSend: boolean;
}

/** A video whose caption AI writes: a movie here, or any video on the Page by Facebook's id. */
export type CaptionFor = { pageId: string; movie?: string; video?: string };
/** `from` is the Facebook caption it was written from. */
export interface SavedCaption {
  caption: string;
  from: string;
  model: string;
  costUsd: number | null;
  prompt: string;
}

/** One post on the account, posted from here or not. Mirrors server/src/instagram/library.ts. */
export interface AccountPost {
  id: string;
  kind: "reel" | "video" | "photo";
  caption: string;
  /** How many pictures an album has; 1 for anything else. */
  items: number;
  createdAt: string | null;
  thumbnail: string | null;
  playable: boolean;
  url: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  commentsOn: boolean;
  durationSec: number | null;
  facebook: { videoId: string | null; batchId: string | null } | null;
}
/** What the Page's token may do beyond listing. */
export interface Rights {
  numbers: boolean;
  comments: boolean;
  remove: boolean;
}
export interface AccountPosts {
  account: { username: string; followers: number | null; posts: number | null } | null;
  reconnect: boolean;
  rights: Rights;
  posts: AccountPost[];
  next: string | null;
}
export interface PostDetails extends AccountPost {
  reached: number | null;
  saves: number | null;
  averageWatchSec: number | null;
  rights: Rights;
}
/** What a post is called: the first line of its caption. */
export const postTitle = (p: AccountPost) => p.caption.split("\n").find((l) => l.trim())?.trim() ?? "No caption";

export const CAPTION_MAX = 2200;
export const MAX_BYTES = 300 * 1024 ** 2;
export const captionLength = (text: string) => [...text.trim()].length;
/** What Instagram wouldn't take. The server checks the same. */
export function captionProblem(text: string): string | null {
  if (captionLength(text) > CAPTION_MAX) return `The Instagram caption has ${captionLength(text)} characters. Instagram takes ${CAPTION_MAX}.`;
  if ((text.match(/#[^\s#]+/g) ?? []).length > 30) return "The Instagram caption has more than 30 hashtags.";
  if ((text.match(/@[\w.]+/g) ?? []).length > 20) return "The Instagram caption has more than 20 @ mentions.";
  return null;
}
const minutes = (s: number) => (s >= 90 ? `${Math.round(s / 60)} minutes` : `${Math.round(s)} seconds`);
/** Why Instagram can't take a movie, or null when it can. The server checks the same (instagram/plan.ts). */
export function unfit(b: { durationSec: number | null; videoBytes: number | null }): string | null {
  const tail = "Instagram takes videos from 3 seconds to 15 minutes, up to 300 MB, so it goes to Facebook only.";
  if (b.durationSec !== null && b.durationSec > 15 * 60) return `This movie is ${minutes(b.durationSec)}. ${tail}`;
  if (b.durationSec !== null && b.durationSec < 3) return `This movie is under 3 seconds. ${tail}`;
  if (b.videoBytes !== null && b.videoBytes > MAX_BYTES) return `This movie is ${Math.round(b.videoBytes / 1024 ** 2)} MB. ${tail}`;
  return null;
}

const movie = (batchId: string, rest = "") => `/api/batches/${encodeURIComponent(batchId)}/instagram${rest}`;
const page = (pageId: string, rest = "") => `/api/pages/${encodeURIComponent(pageId)}/instagram${rest}`;
const video = (v: Posted, rest = "") => `/api/pages/${encodeURIComponent(v.pageId)}/videos/${encodeURIComponent(v.videoId)}/instagram${rest}`;
export const instagramApi = {
  get: (pageId: string) => request<InstagramState>("GET", page(pageId)),
  check: (pageId: string) => request<InstagramState & { found: Lookup; missing: string[] }>("POST", page(pageId, "/check")),
  connect: (pageId: string, accountId: string) => request<InstagramState>("POST", page(pageId, "/connect"), { accountId }),
  disconnect: (pageId: string) => request<InstagramState>("DELETE", page(pageId)),
  save: (pageId: string, accountId: string, s: { aiGenerated: boolean; autoSync: boolean; agreed?: boolean }) => request<InstagramState>("PUT", page(pageId), { accountId, ...s }),
  copies: (pageId: string) => request<{ canSend: boolean; copies: Record<string, { status: InstagramCopy["status"] }> }>("GET", page(pageId, "/copies")),
  posts: (pageId: string, cursor?: string) => request<AccountPosts>("GET", page(pageId, `/posts${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`)),
  post: (pageId: string, id: string) => request<PostDetails>("GET", page(pageId, `/posts/${encodeURIComponent(id)}`)),
  playPost: (pageId: string, id: string, signal?: AbortSignal) => request<{ url: string }>("GET", page(pageId, `/posts/${encodeURIComponent(id)}/play`), undefined, signal),
  setComments: (pageId: string, id: string, on: boolean) => request<{ commentsOn: boolean }>("PUT", page(pageId, `/posts/${encodeURIComponent(id)}/comments`), { on }),
  deletePost: (pageId: string, id: string) => request<{ ok: true }>("DELETE", page(pageId, `/posts/${encodeURIComponent(id)}`)),
  /** The caption AI wrote that the person kept. Null when there is none. */
  caption: ({ pageId, ...which }: CaptionFor) => request<{ caption: SavedCaption | null }>("GET", page(pageId, `/caption?${new URLSearchParams(which)}`)),
  /** A new version. It replaces the kept one only after keepCaption. Nothing is posted. */
  writeCaption: ({ pageId, ...which }: CaptionFor, body: { title: string; text: string; change?: string; current?: string }, signal: AbortSignal) => request<{ caption: SavedCaption }>("POST", page(pageId, "/caption"), { ...which, ...body }, signal),
  keepCaption: ({ pageId, ...which }: CaptionFor) => request<{ ok: true }>("POST", page(pageId, "/caption/keep"), which),
  /** Back to the movie's own caption: nothing is kept for the video any more. */
  dropCaption: ({ pageId, ...which }: CaptionFor) => request<{ ok: true }>("DELETE", page(pageId, `/caption?${new URLSearchParams(which)}`)),
  /** Every Page's Reels on their way, for the progress ring. */
  uploads: () => request<{ uploads: Sending[] }>("GET", "/api/instagram/uploads"),
  copy: (batchId: string) => request<{ copy: InstagramCopy | null }>("GET", movie(batchId)),
  retry: (batchId: string) => request<{ copy: InstagramCopy }>("POST", movie(batchId, "/retry"), {}),
  /** While it waits for its time. `publishAt: null` sends it now. */
  changeMovie: (batchId: string, body: InstagramChange) => request<{ copy: InstagramCopy }>("PUT", movie(batchId), body),
  cancel: (batchId: string) => request<{ copy: InstagramCopy }>("DELETE", movie(batchId)),
  /** By Facebook's video id. */
  later: (v: Posted) => request<InstagramLater>("GET", video(v)),
  facebookFile: (v: Posted) => request<{ file: { bytes: number } | null }>("GET", video(v, "/facebook-file")),
  send: (v: Posted, body: InstagramAsk & { source: "stored" | "facebook" | "upload"; file?: string; /** Left out: as soon as possible. */ publishAt?: string }) => request<InstagramLater>("POST", video(v), body),
  change: (v: Posted, body: InstagramChange) => request<InstagramLater>("PUT", video(v), body),
  scheduled: (pageId: string) => request<{ posts: PlannedPost[] }>("GET", page(pageId, "/scheduled")),
  /** The Page's best times on Facebook. */
  times: (pageId: string) => request<Slots>("GET", page(pageId, "/times")),
  retryVideo: (v: Posted) => request<InstagramLater>("POST", video(v, "/retry"), {}),
  cancelVideo: (v: Posted) => request<InstagramLater>("DELETE", video(v)),
  startFile: (v: Posted, f: { name: string; size: number; contentType: string }) => request<UploadStart & { key: string }>("POST", video(v, "/file"), f),
  finishFile: (v: Posted, key: string, parts: UploadPart[]) => request<{ ok: true }>("POST", video(v, "/file/complete"), { key, parts }),
  dropFile: (v: Posted, key: string) => request<{ ok: true }>("POST", video(v, "/file/drop"), { key }),
};
export const profileUrl = (username: string) => `https://www.instagram.com/${encodeURIComponent(username)}/`;
