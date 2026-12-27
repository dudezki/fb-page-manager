import { config } from "../config.js";

const GRAPH_HOST = "https://graph.facebook.com";

/** Stored as a Page's sync_error too, which is how the app knows the Page needs a new token. */
export const TOKEN_REJECTED = "Facebook rejected the Page token (expired or revoked). Paste a new token in Settings.";

export class GraphError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly subcode: number | null,
    readonly httpStatus: number,
    /** What the upload host adds: its kind of problem, and false when it says the same request would fail again. */
    readonly upload: { type: string | null; retriable: boolean | null } | null = null,
  ) {
    super(message);
  }
  get isRateLimit() {
    return this.code !== null && [4, 17, 32, 613, 80001].includes(this.code);
  }
  get isTokenProblem() {
    return this.code === 190 || this.code === 102;
  }
  /** Facebook has no such object: deleted, taken down, or never there. */
  get isMissing() {
    return this.code === 100 || this.httpStatus === 404;
  }
  get isPermission() {
    return this.code === 10 || this.code === 200 || (this.code !== null && this.code >= 200 && this.code < 300) || this.code === 283;
  }
  /** A message the operator can act on. Never contains the token. */
  get friendly(): string {
    if (this.isTokenProblem) return TOKEN_REJECTED;
    if (this.isRateLimit) return "Facebook rate limit reached. Wait a while and try again.";
    if (this.isPermission) return `Facebook says the token lacks a permission for this: ${this.message}`;
    if (this.code === 1363040) return "Facebook rejected the video's aspect ratio. Reels must be vertical 9:16.";
    if (this.code === 1363128) return "Facebook rejected the video's duration. Reels must be 3 to 90 seconds.";
    if (this.code === 1363127) return "Facebook rejected the video's resolution. Reels need at least 540×960.";
    if (this.code === 1363129) return "Facebook rejected the video's frame rate. Use 24 to 60 fps.";
    if (this.code === 1607002) return "The scheduled time is too early. Pick a time at least 10 minutes from now.";
    return `Facebook error${this.code ? ` ${this.code}` : ""}: ${this.message}`;
  }
}

type Params = Record<string, string | number | boolean | undefined>;

function scrub(text: string, token: string) {
  return token ? text.split(token).join("[token]") : text;
}

interface UploadProblem {
  retriable?: boolean;
  type?: string;
  message?: string;
}
/** The upload host's reason. Its `message` is plain words, or JSON with Facebook's usual error inside. */
function uploadReason(info: UploadProblem): string {
  const said = typeof info.message === "string" ? info.message : "";
  try {
    const inner = JSON.parse(said) as { error?: { message?: string }; message?: string } | null;
    return inner?.error?.message ?? inner?.message ?? said;
  } catch {
    return said;
  }
}

async function parse(res: Response, token: string): Promise<unknown> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  const err = (body as { error?: { message?: string; code?: number; error_subcode?: number } } | null)?.error;
  const info = (body as { debug_info?: UploadProblem } | null)?.debug_info;
  if (!res.ok && !err && info && typeof info === "object") {
    const said = uploadReason(info).slice(0, 200) || info.type || res.statusText;
    throw new GraphError(scrub(said, token), null, null, res.status, { type: info.type ?? null, retriable: info.retriable ?? null });
  }
  if (!res.ok || err) {
    throw new GraphError(scrub(err?.message ?? (text.slice(0, 200) || res.statusText), token), err?.code ?? null, err?.error_subcode ?? null, res.status);
  }
  return body;
}

export function graphUrl(path: string) {
  return `${GRAPH_HOST}/${config.facebook.graphVersion}/${path.replace(/^\//, "")}`;
}

/** GET a Graph path. The token travels in the Authorization header, never in the URL. */
export async function graphGet<T>(path: string, token: string, params: Params = {}): Promise<T> {
  const url = new URL(graphUrl(path));
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  return (await parse(res, token)) as T;
}

export async function graphPost<T>(path: string, token: string, body: Params | FormData, timeoutMs = 60_000): Promise<T> {
  let payload: FormData | URLSearchParams;
  if (body instanceof FormData) payload = body;
  else {
    payload = new URLSearchParams();
    for (const [k, v] of Object.entries(body)) if (v !== undefined) payload.set(k, String(v));
  }
  const res = await fetch(graphUrl(path), {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: payload,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return (await parse(res, token)) as T;
}

export async function graphDelete<T = { success: boolean }>(path: string, token: string): Promise<T> {
  const res = await fetch(graphUrl(path), { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  return (await parse(res, token)) as T;
}

const SEND_PIECE = 256 * 1024;
/** The same bytes handed over piece by piece, telling how many were taken. */
function counted(body: Blob | ArrayBuffer, onSent: (bytes: number) => void): ReadableStream<Uint8Array> {
  const file = body instanceof Blob ? body : new Blob([body]);
  let at = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        onSent(at);
        if (at >= file.size) return c.close();
        const end = Math.min(at + SEND_PIECE, file.size);
        c.enqueue(new Uint8Array(await file.slice(at, end).arrayBuffer()));
        at = end;
      },
    },
    { highWaterMark: 0 },
  );
}

/** Raw request to an absolute URL (used for the Reels upload host). With `onSent` it tells how many bytes have left; the request itself stays the same. */
export async function rawPost<T>(url: string, token: string, headers: Record<string, string>, body: Blob | ArrayBuffer, timeoutMs: number, onSent?: (bytes: number) => void): Promise<T> {
  const size = body instanceof Blob ? body.size : body.byteLength;
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `OAuth ${token}`, ...headers, ...(onSent && { "content-length": String(size) }) },
    ...(onSent ? { body: counted(body, onSent), duplex: "half" } : { body }),
    signal: AbortSignal.timeout(timeoutMs),
  } as RequestInit);
  return (await parse(res, token)) as T;
}

/** Follows `paging.next` until `limit` items are collected. */
export async function graphList<T>(path: string, token: string, params: Params, limit: number): Promise<T[]> {
  const out: T[] = [];
  let page = await graphGet<{ data: T[]; paging?: { next?: string } }>(path, token, { ...params, limit: Math.min(limit, 100) });
  out.push(...page.data);
  while (out.length < limit && page.paging?.next) {
    const next = new URL(page.paging.next);
    next.searchParams.delete("access_token");
    const res = await fetch(next, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    page = (await parse(res, token)) as typeof page;
    out.push(...page.data);
  }
  return out.slice(0, limit);
}

export interface TokenInfo {
  is_valid?: boolean;
  expires_at?: number;
  data_access_expires_at?: number;
  scopes?: string[];
}
/** What Facebook says about the token. It is asked in the request's body, so the token is never part of an address. Null when it won't say. */
export async function inspectToken(token: string): Promise<TokenInfo | null> {
  try {
    return (await graphPost<{ data?: TokenInfo }>("debug_token", token, { method: "get", input_token: token }, 30_000)).data ?? null;
  } catch (e) {
    if (e instanceof GraphError && !e.isTokenProblem) return null;
    throw e;
  }
}
