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

/** Uploading and thumbnails; reading the channel and a video's progress. Nothing wider, so edits and deletions stay in YouTube Studio. */
export const YOUTUBE_SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"] as const;
const API = "https://www.googleapis.com/youtube/v3";
const UPLOAD = "https://www.googleapis.com/upload/youtube/v3";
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
    scope: YOUTUBE_SCOPES.join(" "),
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
  return { access: r.access_token, refresh: r.refresh_token ?? null, scopes: (r.scope ?? "").split(" ") };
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
/** The channel this permission is for, or null when the Google account has none. */
export async function ownChannel(access: string): Promise<Channel | null> {
  type Reply = { items?: { id: string; snippet?: { title?: string; customUrl?: string; thumbnails?: Record<string, { url?: string }> } }[] };
  let r: Reply;
  try {
    r = await json<Reply>(await send(`${API}/channels?part=snippet&mine=true`, { headers: bearer(access) }));
  } catch (e) {
    if (e instanceof GoogleError && e.reason === "youtubeSignupRequired") return null;
    throw e;
  }
  const c = r.items?.[0];
  if (!c) return null;
  const picture = c.snippet?.thumbnails?.medium?.url ?? c.snippet?.thumbnails?.default?.url ?? null;
  return { id: c.id, title: c.snippet?.title || "Untitled channel", handle: c.snippet?.customUrl ?? null, picture: picture?.startsWith("https://") ? picture : null };
}

export interface NewVideo {
  title: string;
  description: string;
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
      snippet: { title: v.title, description: v.description },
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
