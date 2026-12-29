import crypto from "node:crypto";
import { config } from "../config.js";

/**
 * Google's sign-in and the few YouTube Data API calls the app makes, over plain HTTPS. Tokens travel in headers or form
 * bodies, never in an address, and no error from here contains one.
 */

/** A problem to tell the person about, in words for them. */
export class YouTubeError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** What Google answered instead of what was asked for. `reason` is Google's own code. */
export class GoogleError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
  }
  /** The permission was withdrawn or has expired; only the person can give it again. */
  get lostAccess() {
    return this.reason === "invalid_grant";
  }
  get outOfQuota() {
    return ["quotaExceeded", "dailyLimitExceeded", "uploadLimitExceeded"].includes(this.reason);
  }
  /** Worth trying again later by itself. */
  get passing() {
    return this.status === 0 || this.status === 401 || this.status === 429 || this.status >= 500 || ["rateLimitExceeded", "userRateLimitExceeded", "uploadRateLimitExceeded"].includes(this.reason);
  }
}

/** Uploading and thumbnails; reading the channel and its videos. A channel must give both to be connected. */
export const YOUTUBE_SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"] as const;
/** Changing and deleting videos, and reading and answering comments. Asked for only with YOUTUBE_ACCESS=full; people may untick it. */
export const MANAGE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
/** Reading the channel's analytics. Asked for and optional in the same way. */
export const ANALYTICS_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly";
/** What connecting asks Google for now. */
export const askedScopes = (): string[] => [...YOUTUBE_SCOPES, ...(config.youtube.fullAccess ? [MANAGE_SCOPE, ANALYTICS_SCOPE] : [])];
/** What a list of Google's scopes lets the app do beyond uploading and reading. */
export interface ChannelAccess {
  /** Change and delete videos; read and answer comments. */
  manage: boolean;
  analytics: boolean;
}
export const accessOf = (scopes: string[]): ChannelAccess => ({ manage: scopes.includes(MANAGE_SCOPE), analytics: scopes.includes(ANALYTICS_SCOPE) });
/** Only the scopes this app knows, so nothing else Google sends is stored. */
const KNOWN_SCOPES: string[] = [...YOUTUBE_SCOPES, MANAGE_SCOPE, ANALYTICS_SCOPE];
const API = "https://www.googleapis.com/youtube/v3";
const UPLOAD = "https://www.googleapis.com/upload/youtube/v3";
const ANALYTICS = "https://youtubeanalytics.googleapis.com/v2";
const TOKEN = "https://oauth2.googleapis.com/token";

async function send(url: string, init: RequestInit, timeoutMs = 30_000): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new GoogleError(0, "unreachable", "Couldn't reach Google.");
  }
}
async function problem(res: Response): Promise<GoogleError> {
  const body = (await res.json().catch(() => null)) as { error?: string | { message?: string; errors?: { reason?: string }[] }; error_description?: string } | null;
  const e = body?.error;
  if (typeof e === "string") return new GoogleError(res.status, e, body?.error_description ?? e);
  return new GoogleError(res.status, e?.errors?.[0]?.reason ?? "", (e?.message ?? `Google answered ${res.status}.`).replace(/<[^>]*>/g, "").slice(0, 300));
}
async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw await problem(res);
  return (await res.json()) as T;
}
const bearer = (access: string) => ({ authorization: `Bearer ${access}` });

// ---- Sign-in ---------------------------------------------------------------------------------

/** Where Google sends the person back to. Must match the web client's setting exactly. */
export const callbackUrl = () => `${config.appUrl}/api/youtube/callback`;

export function consentUrl(state: string, verifier: string): string {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.search = new URLSearchParams({
    client_id: config.youtube.clientId,
    redirect_uri: callbackUrl(),
    response_type: "code",
    scope: askedScopes().join(" "),
    access_type: "offline",
    // Google only hands out a lasting token when it asks; choosing an account keeps a wrong one from being picked silently.
    prompt: "consent select_account",
    state,
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return u.toString();
}

const form = (fields: Record<string, string>): RequestInit => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
const client = () => ({ client_id: config.youtube.clientId, client_secret: config.youtube.clientSecret });

export async function exchangeCode(code: string, verifier: string) {
  const r = await json<{ access_token: string; refresh_token?: string; scope?: string }>(
    await send(TOKEN, form({ ...client(), grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: callbackUrl() })),
  );
  return { access: r.access_token, refresh: r.refresh_token ?? null, scopes: (r.scope ?? "").split(" ").filter((s) => KNOWN_SCOPES.includes(s)) };
}
export async function freshAccess(refresh: string): Promise<string> {
  return (await json<{ access_token: string }>(await send(TOKEN, form({ ...client(), grant_type: "refresh_token", refresh_token: refresh })))).access_token;
}
/** Tells Google the app gives the permission back. False when Google couldn't be told. */
export async function giveBack(token: string): Promise<boolean> {
  try {
    const res = await send("https://oauth2.googleapis.com/revoke", form({ token }), 15_000);
    return res.ok || (await problem(res)).reason === "invalid_token"; // already withdrawn
  } catch {
    return false;
  }
}

// ---- YouTube ---------------------------------------------------------------------------------

export interface Channel {
  id: string;
  title: string;
  handle: string | null;
  picture: string | null;
}
/** A channel as it is first seen and at each daily check. */
export interface ChannelNow extends Channel {
  /** Null when the channel hides its count. */
  subscribers: number | null;
}
/** The channel this permission is for, or null when the Google account has none. One quota unit, whatever the parts. */
export async function ownChannel(access: string): Promise<ChannelNow | null> {
  type Reply = {
    items?: { id: string; snippet?: { title?: string; customUrl?: string; thumbnails?: Record<string, { url?: string }> }; statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean } }[];
  };
  let r: Reply;
  try {
    r = await json<Reply>(await send(`${API}/channels?part=snippet,statistics&mine=true`, { headers: bearer(access) }));
  } catch (e) {
    if (e instanceof GoogleError && e.reason === "youtubeSignupRequired") return null;
    throw e;
  }
  const c = r.items?.[0];
  if (!c) return null;
  const picture = c.snippet?.thumbnails?.medium?.url ?? c.snippet?.thumbnails?.default?.url ?? null;
  return {
    id: c.id,
    title: c.snippet?.title || "Untitled channel",
    handle: c.snippet?.customUrl ?? null,
    picture: picture?.startsWith("https://") ? picture : null,
    subscribers: c.statistics?.hiddenSubscriberCount ? null : count(c.statistics?.subscriberCount),
  };
}

export interface NewVideo {
  title: string;
  description: string;
  tags: string[];
  visibility: "private" | "unlisted" | "public";
  madeForKids: boolean;
  syntheticMedia: boolean;
  /** Goes public at this time; until then it is private. */
  publishAt: string | null;
  /** Tell the channel's subscribers. */
  notify: boolean;
}
/** Opens a resumable upload. Nothing exists on YouTube until its last byte has arrived. */
export async function openUpload(access: string, v: NewVideo, bytes: number): Promise<string> {
  const res = await send(`${UPLOAD}/videos?uploadType=resumable&part=snippet,status${v.notify ? "" : "&notifySubscribers=false"}`, {
    method: "POST",
    headers: { ...bearer(access), "content-type": "application/json; charset=UTF-8", "x-upload-content-length": String(bytes), "x-upload-content-type": "video/mp4" },
    body: JSON.stringify({
      snippet: { title: v.title, description: v.description, ...(v.tags.length ? { tags: v.tags } : {}) },
      status: {
        privacyStatus: v.publishAt ? "private" : v.visibility,
        ...(v.publishAt ? { publishAt: v.publishAt } : {}),
        selfDeclaredMadeForKids: v.madeForKids,
        containsSyntheticMedia: v.syntheticMedia,
      },
    }),
  });
  if (!res.ok) throw await problem(res);
  const at = res.headers.get("location");
  if (!at || !isGoogle(at)) throw new GoogleError(502, "noAddress", "YouTube didn't say where to send the video.");
  return at;
}
const isGoogle = (address: string) => {
  const u = URL.parse(address);
  return u?.protocol === "https:" && u.hostname.endsWith(".googleapis.com");
};

/** Where an upload stands: how many bytes YouTube has, its video once complete, or that the address no longer works. */
export type Standing = { received: number } | { videoId: string } | "expired";
async function standing(res: Response): Promise<Standing> {
  if (res.status === 308) {
    const m = /^bytes=0-(\d+)$/.exec(res.headers.get("range") ?? "");
    return { received: m ? Number(m[1]) + 1 : 0 };
  }
  if (res.status === 404 || res.status === 410) return "expired";
  const v = await json<{ id?: string }>(res);
  if (!v.id) throw new GoogleError(502, "noVideo", "YouTube took the file but didn't name the video.");
  return { videoId: v.id };
}
export const askUpload = async (address: string, total: number) => standing(await send(address, { method: "PUT", headers: { "content-range": `bytes */${total}` } }));
export const sendPart = async (address: string, part: Blob, from: number, total: number) =>
  standing(await send(address, { method: "PUT", headers: { "content-range": `bytes ${from}-${from + part.size - 1}/${total}`, "content-type": "video/mp4" }, body: part }, 75_000));
export const dropUpload = (address: string) => send(address, { method: "DELETE" }, 10_000).then(() => undefined, () => undefined);

export type Processing = { state: "working" | "ready" | "missing" } | { state: "failed" | "rejected"; reason: string };
export async function videoState(access: string, id: string): Promise<Processing> {
  const r = await json<{ items?: { status?: { uploadStatus?: string; failureReason?: string; rejectionReason?: string } }[] }>(
    await send(`${API}/videos?part=status&id=${encodeURIComponent(id)}`, { headers: bearer(access) }),
  );
  const s = r.items?.[0]?.status;
  if (!s || s.uploadStatus === "deleted") return { state: "missing" };
  if (s.uploadStatus === "processed") return { state: "ready" };
  if (s.uploadStatus === "failed") return { state: "failed", reason: s.failureReason ?? "" };
  if (s.uploadStatus === "rejected") return { state: "rejected", reason: s.rejectionReason ?? "" };
  return { state: "working" };
}
export async function setThumbnail(access: string, id: string, image: Blob) {
  await json(await send(`${UPLOAD}/thumbnails/set?videoId=${encodeURIComponent(id)}&uploadType=media`, { method: "POST", headers: { ...bearer(access), "content-type": image.type }, body: image }));
}

// ---- Changing and deleting a video (youtube.force-ssl) ---------------------------------------

type FullSnippet = { channelId?: string; title?: string; description?: string; categoryId?: string; tags?: string[]; defaultLanguage?: string; defaultAudioLanguage?: string };
type FullStatus = { privacyStatus?: string; publishAt?: string; embeddable?: boolean; license?: string; publicStatsViewable?: boolean; selfDeclaredMadeForKids?: boolean; containsSyntheticMedia?: boolean };
/** A video as YouTube holds it, with everything a change has to send back. Null when YouTube has no such video. */
export interface HeldVideo {
  channelId: string | null;
  title: string;
  description: string;
  visibility: "private" | "unlisted" | "public";
  /** Private until this time, then public. */
  publishAt: string | null;
  snippet: FullSnippet;
  status: FullStatus;
}
export async function heldVideo(access: string, id: string): Promise<HeldVideo | null> {
  const p = new URLSearchParams({ part: "snippet,status", id });
  const v = (await json<{ items?: { snippet?: FullSnippet; status?: FullStatus & { uploadStatus?: string } }[] }>(await send(`${API}/videos?${p}`, { headers: bearer(access) }))).items?.[0];
  if (!v?.snippet || v.status?.uploadStatus === "deleted") return null;
  const privacy = v.status?.privacyStatus;
  return {
    channelId: v.snippet.channelId ?? null,
    title: v.snippet.title ?? "",
    description: v.snippet.description ?? "",
    visibility: privacy === "public" || privacy === "unlisted" ? privacy : "private",
    publishAt: v.status?.publishAt ?? null,
    snippet: v.snippet,
    status: v.status ?? {},
  };
}
export interface VideoChange {
  title: string;
  description: string;
  visibility: "private" | "unlisted" | "public";
  /** Left out, the video keeps the tags it has. The same goes for all below. */
  tags?: string[];
  /** When a private video goes public; null takes the time away. */
  publishAt?: string | null;
  madeForKids?: boolean;
  syntheticMedia?: boolean;
}
/** The time a video goes public after a change. Only a private video can have one. */
export const publishTime = (held: HeldVideo, to: VideoChange) => (to.visibility !== "private" ? null : to.publishAt === undefined ? held.publishAt : to.publishAt);
/**
 * Changes a video's title, description, tags, who can see it and when, and the two answers. YouTube replaces the whole of each part it is sent and
 * forgets what is left out, so everything else it holds (category, tags, languages, the answers about children and
 * altered content, embedding, licence) goes back as it was read. A time to go public only stays while the video stays
 * private: any other choice takes effect now.
 */
export async function changeVideo(access: string, id: string, held: HeldVideo, to: VideoChange): Promise<void> {
  const { categoryId, tags, defaultLanguage, defaultAudioLanguage } = held.snippet;
  if (!categoryId) throw new GoogleError(502, "noCategory", "YouTube didn't say which category the video has.");
  const { embeddable, license, publicStatsViewable, selfDeclaredMadeForKids, containsSyntheticMedia } = held.status;
  const body = {
    id,
    snippet: { title: to.title, description: to.description, categoryId, tags: to.tags ?? tags, defaultLanguage, defaultAudioLanguage },
    status: { privacyStatus: to.visibility, publishAt: publishTime(held, to) ?? undefined, embeddable, license, publicStatsViewable, selfDeclaredMadeForKids: to.madeForKids ?? selfDeclaredMadeForKids, containsSyntheticMedia: to.syntheticMedia ?? containsSyntheticMedia },
  };
  await json(await send(`${API}/videos?part=snippet,status`, { method: "PUT", headers: { ...bearer(access), "content-type": "application/json" }, body: JSON.stringify(body) }));
}
/** Removes a video from YouTube for good. */
export async function deleteVideo(access: string, id: string): Promise<void> {
  const res = await send(`${API}/videos?id=${encodeURIComponent(id)}`, { method: "DELETE", headers: bearer(access) });
  if (!res.ok) throw await problem(res);
}

// ---- The channel's own settings (reading: youtube.readonly, changing: youtube.force-ssl) --------------

/** Every setting YouTube lets an update write. One that is left out of an update is cleared, except the language, which becomes "en". */
const SETTINGS = ["description", "keywords", "country", "defaultLanguage", "trackingAnalyticsAccountId", "unsubscribedTrailer"] as const;
export type BrandingSettings = Partial<Record<(typeof SETTINGS)[number], string>>;
export interface HeldBranding {
  id: string;
  title: string;
  handle: string | null;
  picture: string | null;
  banner: string | null;
  settings: BrandingSettings;
}
/** The channel this permission is for, with its settings. One quota unit. */
export async function channelBranding(access: string): Promise<HeldBranding | null> {
  type Reply = { items?: { id: string; snippet?: { title?: string; customUrl?: string; thumbnails?: Record<string, { url?: string }> }; brandingSettings?: { channel?: Record<string, unknown>; image?: { bannerExternalUrl?: string } } }[] };
  const c = (await json<Reply>(await send(`${API}/channels?part=snippet,brandingSettings&mine=true`, { headers: bearer(access) }))).items?.[0];
  if (!c) return null;
  const held = c.brandingSettings?.channel ?? {};
  return {
    id: c.id,
    title: c.snippet?.title || "Untitled channel",
    handle: c.snippet?.customUrl ?? null,
    picture: httpsOnly(c.snippet?.thumbnails?.high?.url ?? c.snippet?.thumbnails?.medium?.url ?? c.snippet?.thumbnails?.default?.url),
    banner: httpsOnly(c.brandingSettings?.image?.bannerExternalUrl),
    settings: Object.fromEntries(SETTINGS.flatMap((k) => (typeof held[k] === "string" && held[k] ? [[k, held[k]]] : []))),
  };
}
/** Replaces all of the channel's settings: `settings` has to hold every one that should stay. 50 quota units. */
export async function updateBranding(access: string, id: string, settings: BrandingSettings): Promise<void> {
  const channel = Object.fromEntries(Object.entries(settings).filter(([, v]) => v)); // an empty one is cleared by leaving it out
  await json(await send(`${API}/channels?part=brandingSettings`, { method: "PUT", headers: { ...bearer(access), "content-type": "application/json" }, body: JSON.stringify({ id, brandingSettings: { channel } }) }));
}
/**
 * Uploads a banner, which also puts it on the channel: since the reference of 2026-12-03 no second call is needed, and
 * `channels.update` no longer takes a banner. 50 quota units.
 */
export async function putBanner(access: string, image: Blob): Promise<void> {
  await json(await send(`${UPLOAD}/channelBanners/insert?uploadType=media`, { method: "POST", headers: { ...bearer(access), "content-type": image.type }, body: image }, 60_000));
}

// ---- Comments (youtube.force-ssl) --------------------------------------------------------------

export interface YouTubeComment {
  id: string;
  /** The writer's channel, where YouTube gives it. */
  authorId: string;
  authorName: string;
  authorPicture: string | null;
  text: string;
  at: string | null;
}
export interface YouTubeCommentThread {
  /** The top-level comment's id: replies are sent to it. */
  id: string;
  videoId: string | null;
  /** How many replies YouTube counts. `comments` may hold fewer: a list gives five at most. */
  totalReplies: number;
  /** The top-level comment first, then the replies YouTube sent along. */
  comments: YouTubeComment[];
}
type RawComment = { id?: string; snippet?: { authorDisplayName?: string; authorProfileImageUrl?: string; authorChannelId?: { value?: string }; textOriginal?: string; textDisplay?: string; publishedAt?: string } };
const comment = (c: RawComment): YouTubeComment | null =>
  c.id
    ? {
        id: c.id,
        authorId: c.snippet?.authorChannelId?.value ?? "",
        authorName: c.snippet?.authorDisplayName ?? "",
        authorPicture: httpsOnly(c.snippet?.authorProfileImageUrl),
        text: c.snippet?.textOriginal ?? c.snippet?.textDisplay ?? "",
        at: c.snippet?.publishedAt ?? null,
      }
    : null;
/** The newest comment threads on all of a channel's videos, newest first. One page: 1 quota unit. */
export async function commentThreads(access: string, channelId: string, max = 50): Promise<YouTubeCommentThread[]> {
  const p = new URLSearchParams({ part: "snippet,replies", allThreadsRelatedToChannelId: channelId, maxResults: String(max), order: "time", textFormat: "plainText" });
  type Item = { id?: string; snippet?: { videoId?: string; totalReplyCount?: number; topLevelComment?: RawComment }; replies?: { comments?: RawComment[] } };
  const items = (await json<{ items?: Item[] }>(await send(`${API}/commentThreads?${p}`, { headers: bearer(access) }))).items ?? [];
  return items.flatMap((t) => {
    const top = t.snippet?.topLevelComment && comment(t.snippet.topLevelComment);
    if (!top) return [];
    return [{ id: top.id, videoId: t.snippet?.videoId ?? null, totalReplies: t.snippet?.totalReplyCount ?? 0, comments: [top, ...(t.replies?.comments ?? []).flatMap((c) => comment(c) ?? [])] }];
  });
}
/** Every reply under one comment (up to 100), for a thread the list cut short. 1 quota unit. */
export async function commentReplies(access: string, parentId: string): Promise<YouTubeComment[]> {
  const p = new URLSearchParams({ part: "snippet", parentId, maxResults: "100", textFormat: "plainText" });
  return ((await json<{ items?: RawComment[] }>(await send(`${API}/comments?${p}`, { headers: bearer(access) }))).items ?? []).flatMap((c) => comment(c) ?? []);
}
/** Answers a comment as the channel. 50 quota units. */
export async function replyToComment(access: string, parentId: string, text: string): Promise<{ id: string | null }> {
  const body = { snippet: { parentId, textOriginal: text } };
  const r = await json<{ id?: string }>(await send(`${API}/comments?part=snippet`, { method: "POST", headers: { ...bearer(access), "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { id: r.id ?? null };
}

// ---- Reading the channel's own videos (youtube.readonly) --------------------------------------

export interface ChannelTotals {
  /** Null when the channel hides its count. */
  subscribers: number | null;
  views: number;
  videos: number;
  /** The playlist that holds everything the channel uploaded. */
  uploads: string | null;
}
const count = (n: unknown): number | null => (typeof n === "string" && /^\d+$/.test(n) ? Number(n) : null);
// ---- Analytics -------------------------------------------------------------------------------

/** One day of a channel, as YouTube Analytics counts it. */
export interface ChannelDay {
  /** YYYY-MM-DD, in YouTube's own day. */
  day: string;
  views: number;
  minutesWatched: number;
  gained: number;
  lost: number;
}
/**
 * The channel's days between two dates, oldest first (YouTube Analytics `reports.query`, one request of that API's
 * own quota). Needs the analytics permission. YouTube leaves out the newest two or three days, which it hasn't
 * counted yet, and may leave out days with nothing; columns are read by name, as the answer orders them itself.
 */
export async function channelDays(access: string, channelId: string, startDate: string, endDate: string): Promise<ChannelDay[]> {
  const p = new URLSearchParams({ ids: `channel==${channelId}`, startDate, endDate, metrics: "views,estimatedMinutesWatched,subscribersGained,subscribersLost", dimensions: "day", sort: "day" });
  const t = await json<{ columnHeaders?: { name?: string }[]; rows?: unknown[][] }>(await send(`${ANALYTICS}/reports?${p}`, { headers: bearer(access) }));
  const col = (name: string) => (t.columnHeaders ?? []).findIndex((h) => h.name === name);
  const [d, v, m, g, l] = ["day", "views", "estimatedMinutesWatched", "subscribersGained", "subscribersLost"].map(col);
  const n = (row: unknown[], i: number | undefined) => (i !== undefined && i >= 0 && Number.isFinite(Number(row[i])) ? Math.max(0, Number(row[i])) : 0);
  return (t.rows ?? []).flatMap((r) => {
    const day = d !== undefined && d >= 0 ? String(r[d]) : "";
    return /^\d{4}-\d{2}-\d{2}$/.test(day) ? [{ day, views: n(r, v), minutesWatched: n(r, m), gained: n(r, g), lost: n(r, l) }] : [];
  });
}

const httpsOnly = (u: string | undefined) => (u?.startsWith("https://") ? u : null);

/** The channel this permission is for, with its totals. Null when the Google account has none. */
export async function channelWithTotals(access: string): Promise<(Channel & ChannelTotals) | null> {
  type Reply = {
    items?: {
      id: string;
      snippet?: { title?: string; customUrl?: string; thumbnails?: Record<string, { url?: string }> };
      statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean; viewCount?: string; videoCount?: string };
      contentDetails?: { relatedPlaylists?: { uploads?: string } };
    }[];
  };
  const c = (await json<Reply>(await send(`${API}/channels?part=snippet,statistics,contentDetails&mine=true`, { headers: bearer(access) }))).items?.[0];
  if (!c) return null;
  return {
    id: c.id,
    title: c.snippet?.title || "Untitled channel",
    handle: c.snippet?.customUrl ?? null,
    picture: httpsOnly(c.snippet?.thumbnails?.medium?.url ?? c.snippet?.thumbnails?.default?.url),
    subscribers: c.statistics?.hiddenSubscriberCount ? null : count(c.statistics?.subscriberCount),
    views: count(c.statistics?.viewCount) ?? 0,
    videos: count(c.statistics?.videoCount) ?? 0,
    uploads: c.contentDetails?.relatedPlaylists?.uploads || null,
  };
}

export const VIDEOS_PER_PAGE = 25;
/** One page of the channel's uploads, newest first: only their ids. `next` is Google's own page token. */
export async function uploadsPage(access: string, playlist: string, pageToken?: string): Promise<{ ids: string[]; next: string | null }> {
  const u = new URLSearchParams({ part: "contentDetails", playlistId: playlist, maxResults: String(VIDEOS_PER_PAGE), ...(pageToken ? { pageToken } : {}) });
  try {
    const r = await json<{ nextPageToken?: string; items?: { contentDetails?: { videoId?: string } }[] }>(await send(`${API}/playlistItems?${u}`, { headers: bearer(access) }));
    return { ids: (r.items ?? []).flatMap((i) => i.contentDetails?.videoId ?? []), next: r.nextPageToken ?? null };
  } catch (e) {
    // A channel that never uploaded has no such playlist yet.
    if (e instanceof GoogleError && e.reason === "playlistNotFound") return { ids: [], next: null };
    throw e;
  }
}

export interface ListedVideo {
  id: string;
  title: string;
  thumbnail: string | null;
  /** A sharper picture where YouTube has one, for a card that fills with it. */
  thumbnailLarge: string | null;
  durationSec: number | null;
  /** Width over height, where YouTube says. */
  aspect: number | null;
  /** A Short, by the rule in `isShort`: YouTube's API doesn't say. */
  short: boolean;
  /** It may be played inside another site. */
  embeddable: boolean;
  /** When it was uploaded. */
  publishedAt: string | null;
  visibility: "private" | "unlisted" | "public";
  /** Private until this time, then public. */
  publishAt: string | null;
  state: "ready" | "working" | "failed" | "rejected";
  /** Null where YouTube gives none: likes hidden, comments off, or not processed yet. */
  views: number | null;
  likes: number | null;
  comments: number | null;
}
/** "PT1H2M3S" as seconds. */
export function isoSeconds(d: string | undefined): number | null {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(d ?? "");
  return m && d !== "P" ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : null;
}
/** A video's channel and its own words. Null when YouTube has no such video, or it can't be seen with this permission. */
export async function videoWords(access: string, id: string): Promise<{ channelId: string | null; title: string; description: string } | null> {
  const p = new URLSearchParams({ part: "snippet", id, fields: "items(snippet(channelId,title,description))" });
  const s = (await json<{ items?: { snippet?: { channelId?: string; title?: string; description?: string } }[] }>(await send(`${API}/videos?${p}`, { headers: bearer(access) }))).items?.[0]?.snippet;
  return s ? { channelId: s.channelId ?? null, title: s.title ?? "", description: s.description ?? "" } : null;
}

/** YouTube's own limit for a Short: three minutes, square or upright. */
export const SHORT_MAX_SEC = 180;
/**
 * Whether a video is a Short. YouTube's API has no field for it, so this goes by YouTube's own rule: up to three
 * minutes and square or upright. Where the shape isn't known, only "#shorts" in its title or description counts.
 */
export function isShort(v: { durationSec: number | null; aspect: number | null; title: string; description: string }): boolean {
  if (v.durationSec === null || v.durationSec > SHORT_MAX_SEC) return false;
  if (v.aspect !== null) return v.aspect <= 1;
  return /(^|\s)#shorts\b/i.test(`${v.title} ${v.description}`);
}
/** These videos' details, in the order asked. One that is gone is left out. At most 50 ids. */
export async function videosById(access: string, ids: string[]): Promise<ListedVideo[]> {
  if (!ids.length) return [];
  type Item = {
    id: string;
    snippet?: { title?: string; description?: string; publishedAt?: string; thumbnails?: Record<string, { url?: string }> };
    status?: { uploadStatus?: string; privacyStatus?: string; publishAt?: string; embeddable?: boolean };
    player?: { embedWidth?: string | number; embedHeight?: string | number };
    statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
    contentDetails?: { duration?: string };
  };
  const u = new URLSearchParams({ part: "snippet,status,statistics,contentDetails,player", id: ids.slice(0, 50).join(","), maxResults: "50", maxHeight: "720" }); // maxHeight: YouTube then gives the player's size, which has the video's shape
  const found = new Map(((await json<{ items?: Item[] }>(await send(`${API}/videos?${u}`, { headers: bearer(access) }))).items ?? []).map((v) => [v.id, v]));
  return ids.flatMap((id) => {
    const v = found.get(id);
    const up = v?.status?.uploadStatus;
    if (!v || up === "deleted") return [];
    const privacy = v.status?.privacyStatus;
    const [w, h] = [Number(v.player?.embedWidth), Number(v.player?.embedHeight)];
    const aspect = w > 0 && h > 0 ? Math.round((w / h) * 1000) / 1000 : null;
    const title = v.snippet?.title || "Untitled";
    const durationSec = isoSeconds(v.contentDetails?.duration);
    return {
      id,
      title,
      thumbnail: httpsOnly(v.snippet?.thumbnails?.medium?.url ?? v.snippet?.thumbnails?.default?.url),
      thumbnailLarge: httpsOnly(v.snippet?.thumbnails?.maxres?.url),
      durationSec,
      aspect,
      short: isShort({ durationSec, aspect, title, description: v.snippet?.description ?? "" }),
      embeddable: v.status?.embeddable !== false,
      publishedAt: v.snippet?.publishedAt ?? null,
      visibility: privacy === "public" || privacy === "unlisted" ? privacy : "private",
      publishAt: v.status?.publishAt ?? null,
      state: up === "failed" ? "failed" : up === "rejected" ? "rejected" : up === "processed" ? "ready" : "working",
      views: count(v.statistics?.viewCount),
      likes: count(v.statistics?.likeCount),
      comments: count(v.statistics?.commentCount),
    };
  });
}
