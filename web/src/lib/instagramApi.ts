import { request } from "../api";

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
export interface InstagramCopy {
  status: "waiting" | "uploading" | "processing" | "done" | "failed" | "refused" | "cancelled";
  /** The account's username, without the @. */
  account: string;
  publishAt: string | null;
  waitsFor: "facebook" | "time" | null;
  url: string | null;
  note: string | null;
  error: string | null;
  keepUntil: string;
  hold: "reconnect" | "off" | null;
  canStop: boolean;
  canRetry: boolean;
}

export const CAPTION_MAX = 2200;
const minutes = (s: number) => (s >= 90 ? `${Math.round(s / 60)} minutes` : `${Math.round(s)} seconds`);
/** Why Instagram can't take a movie, or null when it can. The server checks the same (instagram/plan.ts). */
export function unfit(b: { durationSec: number | null; videoBytes: number | null }): string | null {
  const tail = "Instagram takes videos from 3 seconds to 15 minutes, up to 300 MB, so it goes to Facebook only.";
  if (b.durationSec !== null && b.durationSec > 15 * 60) return `This movie is ${minutes(b.durationSec)}. ${tail}`;
  if (b.durationSec !== null && b.durationSec < 3) return `This movie is under 3 seconds. ${tail}`;
  if (b.videoBytes !== null && b.videoBytes > 300 * 1024 ** 2) return `This movie is ${Math.round(b.videoBytes / 1024 ** 2)} MB. ${tail}`;
  return null;
}

const movie = (batchId: string, rest = "") => `/api/batches/${encodeURIComponent(batchId)}/instagram${rest}`;
const page = (pageId: string, rest = "") => `/api/pages/${encodeURIComponent(pageId)}/instagram${rest}`;
export const instagramApi = {
  get: (pageId: string) => request<InstagramState>("GET", page(pageId)),
  check: (pageId: string) => request<InstagramState & { found: Lookup }>("POST", page(pageId, "/check")),
  connect: (pageId: string, accountId: string) => request<InstagramState>("POST", page(pageId, "/connect"), { accountId }),
  disconnect: (pageId: string) => request<InstagramState>("DELETE", page(pageId)),
  copy: (batchId: string) => request<{ copy: InstagramCopy | null }>("GET", movie(batchId)),
  retry: (batchId: string) => request<{ copy: InstagramCopy }>("POST", movie(batchId, "/retry"), {}),
  cancel: (batchId: string) => request<{ copy: InstagramCopy }>("DELETE", movie(batchId)),
};
export const profileUrl = (username: string) => `https://www.instagram.com/${encodeURIComponent(username)}/`;
