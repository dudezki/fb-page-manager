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
}

const page = (pageId: string, rest = "") => `/api/pages/${encodeURIComponent(pageId)}/instagram${rest}`;
export const instagramApi = {
  get: (pageId: string) => request<InstagramState>("GET", page(pageId)),
  check: (pageId: string) => request<InstagramState & { found: Lookup }>("POST", page(pageId, "/check")),
  connect: (pageId: string, accountId: string) => request<InstagramState>("POST", page(pageId, "/connect"), { accountId }),
  disconnect: (pageId: string) => request<InstagramState>("DELETE", page(pageId)),
};
export const profileUrl = (username: string) => `https://www.instagram.com/${encodeURIComponent(username)}/`;
