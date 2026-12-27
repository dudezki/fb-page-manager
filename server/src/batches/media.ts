import { randomBytes } from "node:crypto";
import { AwsClient } from "aws4fetch";

/**
 * Movie and thumbnail files live in a private Cloudflare R2 bucket (S3 API). The bucket is never public:
 * browsers upload with short-lived signed URLs issued per file, and every read goes through this API.
 *
 * Env: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET. R2_ENDPOINT overrides the
 * endpoint (local tests only).
 */

export const VIDEO_TYPES = ["video/mp4"];
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const MAX_VIDEO_BYTES = 10 * 1024 ** 3; // App ceiling (Meta states no Page video size limit); keep in step with VIDEO_MAX_BYTES in publish.ts
export const MAX_THUMB_BYTES = 10 * 1024 ** 2; // Facebook's thumbnail limit

/** Part size for browser multipart uploads. R2 needs equal parts (except the last) of at least 5 MiB. */
export const PART_BYTES = 64 * 1024 ** 2;
/** Files at or below this go up in one signed PUT. */
export const SINGLE_PUT_MAX = PART_BYTES;
/** Signed upload URLs stay valid this long, enough for a 10 GB upload on a slow line. */
const UPLOAD_URL_SECONDS = 6 * 60 * 60;

export const pathPrefix = (batchId: string) => `batches/${batchId}/`;

/**
 * True when `key` is a key this app issued for that movie: its folder plus one plain file name (see newKey).
 * Anything else is refused, because a key such as `batches/a/../b/file` starts with the right folder but
 * resolves to another movie's file once it becomes a URL.
 */
export function ownsKey(batchId: string, key: string) {
  const prefix = pathPrefix(batchId);
  return key.startsWith(prefix) && /^[a-z0-9][a-z0-9.-]*$/.test(key.slice(prefix.length));
}

export class StorageError extends Error {}

type FileKind = "video" | "thumbnail";
const typesFor = (kind: FileKind) => (kind === "video" ? VIDEO_TYPES : IMAGE_TYPES);
const cleanType = (t: string | null | undefined) => (t ?? "").split(";")[0]!.trim().toLowerCase();

/**
 * The content type to send for a stored file, or null when it must not be served. A signed upload link
 * stays valid for hours, so a file can be replaced after it was checked: what storage says now is only
 * passed on when it is one of the types this app accepts, never as HTML or script.
 */
export function servableType(kind: FileKind, storedType: string | null | undefined): string | null {
  const t = cleanType(storedType);
  return typesFor(kind).includes(t) ? t : null;
}

/** What is wrong with a stored file's type or size, or null when it is fine. `expectedBytes` is the size recorded when it was checked. */
export function storedFileProblem(kind: FileKind, info: { size: number; contentType: string } | null, expectedBytes?: number | null): string | null {
  const what = kind === "video" ? "video" : "thumbnail";
  if (!info) return `The ${what} file is missing from storage. Upload it again.`;
  if (!servableType(kind, info.contentType)) return `The ${what} file is no longer a supported type. Upload it again.`;
  if (info.size <= 0 || info.size > (kind === "video" ? MAX_VIDEO_BYTES : MAX_THUMB_BYTES)) return `The ${what} file is too large. Upload it again.`;
  if (expectedBytes != null && info.size !== expectedBytes) return `The ${what} file changed after it was uploaded. Upload it again.`;
  return null;
}

let cached: { client: AwsClient; base: string } | null | undefined;
function r2() {
  if (cached !== undefined) return cached;
  const { R2_ACCOUNT_ID: account, R2_ACCESS_KEY_ID: key, R2_SECRET_ACCESS_KEY: secret, R2_BUCKET: bucket } = process.env;
  if (!key || !secret || !bucket || (!account && !process.env.R2_ENDPOINT)) return (cached = null);
  const endpoint = (process.env.R2_ENDPOINT ?? `https://${account}.r2.cloudflarestorage.com`).replace(/\/+$/, "");
  cached = { client: new AwsClient({ accessKeyId: key, secretAccessKey: secret, service: "s3", region: "auto" }), base: `${endpoint}/${bucket}` };
  return cached;
}

export const storageReady = () => !!r2();

function store() {
  const s = r2();
  if (!s) throw new StorageError("File storage is not set up. Add the R2 settings to the project.");
  return s;
}

const objectUrl = (key: string) => `${store().base}/${key.split("/").map(encodeURIComponent).join("/")}`;

/** A storage key for a new upload: the movie's folder, a random part, then a tidy file name. */
export function newKey(batchId: string, fileName: string, folder = pathPrefix(batchId)) {
  const safe = fileName.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "file";
  return `${folder}${randomBytes(8).toString("hex")}-${safe}`;
}

async function call(method: string, key: string, init: { query?: Record<string, string>; headers?: Record<string, string>; body?: string | Uint8Array } = {}) {
  const url = new URL(objectUrl(key));
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  return store().client.fetch(url.toString(), { method, headers: init.headers, body: init.body });
}

async function presign(method: "PUT" | "GET", key: string, query: Record<string, string> = {}, seconds = UPLOAD_URL_SECONDS) {
  const url = new URL(objectUrl(key));
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  url.searchParams.set("X-Amz-Expires", String(seconds));
  const signed = await store().client.sign(url.toString(), { method, aws: { signQuery: true } });
  return signed.url;
}

async function failed(what: string, res: Response) {
  const code = (await res.text().catch(() => "")).match(/<Code>([^<]+)/)?.[1];
  return new StorageError(`${what} failed (storage ${res.status}${code ? `: ${code}` : ""}).`);
}

/** Stores a small file the server made itself (e.g. a thumbnail rendered in the browser and checked here). */
export async function putObject(key: string, bytes: Uint8Array, contentType: string) {
  const res = await call("PUT", key, { headers: { "content-type": contentType }, body: bytes });
  if (!res.ok) throw await failed("Saving the file", res);
}

/** Size and type of a stored file, or null when it doesn't exist. */
export async function blobInfo(key: string): Promise<{ size: number; contentType: string } | null> {
  const res = await call("HEAD", key);
  if (res.status === 404) return null;
  if (!res.ok) throw new StorageError(`Checking the file failed (storage ${res.status}).`);
  return { size: Number(res.headers.get("content-length") ?? 0), contentType: (res.headers.get("content-type") ?? "").split(";")[0]!.trim() };
}

/** Opens a (possibly partial) read stream. Returns the body and headers to forward, or null when missing. */
export async function openBlob(key: string, range?: string) {
  const res = await call("GET", key, { headers: range ? { range } : undefined });
  if (res.status === 404 || res.status === 416) return null;
  if (!(res.status === 200 || res.status === 206) || !res.body) throw new StorageError(`Reading the file failed (storage ${res.status}).`);
  return { stream: res.body, headers: res.headers, status: res.status };
}

/** Reads bytes [start, end] inclusive into memory (used for chunked Facebook uploads). */
export async function readRange(key: string, start: number, end: number): Promise<Blob> {
  const r = await openBlob(key, `bytes=${start}-${end}`);
  if (!r) throw new Error("Video file is missing from storage.");
  const buf = await new Response(r.stream).arrayBuffer();
  if (buf.byteLength !== end - start + 1) throw new Error("Storage returned an unexpected byte range.");
  return new Blob([buf]);
}

export async function readBuffer(key: string, onRead?: (bytes: number) => void): Promise<ArrayBuffer> {
  const r = await openBlob(key);
  if (!r) throw new Error("File is missing from storage.");
  if (!onRead) return new Response(r.stream).arrayBuffer();
  let read = 0;
  const count = new TransformStream<Uint8Array, Uint8Array>({
    transform(part, c) {
      onRead((read += part.byteLength));
      c.enqueue(part);
    },
  });
  return new Response(r.stream.pipeThrough(count)).arrayBuffer();
}

export async function readAll(key: string): Promise<Blob> {
  const r = await openBlob(key);
  if (!r) throw new Error("File is missing from storage.");
  return new Blob([await new Response(r.stream).arrayBuffer()], { type: r.headers.get("content-type") ?? undefined });
}

export async function deleteBlobs(keys: (string | null)[], opts: { throwOnError?: boolean } = {}) {
  const list = keys.filter((k): k is string => !!k);
  if (!list.length) return;
  const run = Promise.all(
    list.map(async (k) => {
      const res = await call("DELETE", k);
      if (!res.ok && res.status !== 404) throw new StorageError(`Deleting the file failed (storage ${res.status}).`);
    }),
  );
  if (opts.throwOnError) await run;
  else await run.catch(() => {});
}

// ---- Browser uploads ---------------------------------------------------------

/** One signed PUT URL for a small file. */
export const signedPut = (key: string) => presign("PUT", key);

/**
 * A short-lived signed GET link to one stored file, for a service that must fetch it itself (Kling reads the motion
 * clip this way). The bucket stays private: the link names one file and expires.
 */
export const signedGet = (key: string, seconds: number) => presign("GET", key, {}, seconds);

/** Starts a multipart upload and signs a PUT URL for every part. */
export async function startMultipart(key: string, contentType: string, size: number) {
  const res = await call("POST", key, { query: { uploads: "" }, headers: { "content-type": contentType } });
  if (!res.ok) throw await failed("Starting the upload", res);
  const uploadId = (await res.text()).match(/<UploadId>([^<]+)<\/UploadId>/)?.[1];
  if (!uploadId) throw new StorageError("Starting the upload failed (no upload id).");
  const count = Math.ceil(size / PART_BYTES);
  const urls = await Promise.all(Array.from({ length: count }, (_, i) => presign("PUT", key, { partNumber: String(i + 1), uploadId })));
  return { uploadId, partSize: PART_BYTES, urls };
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function completeMultipart(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]) {
  const body =
    "<CompleteMultipartUpload>" +
    [...parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${xml(p.etag)}</ETag></Part>`)
      .join("") +
    "</CompleteMultipartUpload>";
  const res = await call("POST", key, { query: { uploadId }, headers: { "content-type": "application/xml" }, body });
  const text = await res.text();
  // S3 can answer 200 with an <Error> body for a failed completion.
  if (!res.ok || /<Error>/.test(text)) throw new StorageError(`Finishing the upload failed (storage ${res.status}${text.match(/<Code>([^<]+)/)?.[1] ? `: ${text.match(/<Code>([^<]+)/)![1]}` : ""}).`);
}

export async function abortMultipart(key: string, uploadId: string) {
  await call("DELETE", key, { query: { uploadId } }).catch(() => undefined);
}
