import { api, ApiError, type Batch } from "./api";

export interface VideoMeta {
  durationSec: number | null;
  width: number | null;
  height: number | null;
}

/** Reads duration and size from the file in the browser (no upload needed). */
export function readVideoMeta(file: File): Promise<VideoMeta> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    const done = (meta: VideoMeta) => {
      URL.revokeObjectURL(url);
      resolve(meta);
    };
    v.onloadedmetadata = () =>
      done({
        durationSec: Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : null,
        width: v.videoWidth || null,
        height: v.videoHeight || null,
      });
    v.onerror = () => done({ durationSec: null, width: null, height: null });
    v.src = url;
  });
}

/** Strips the extension and tidies separators: "the_ember-dragon.mp4" → "The ember dragon". */
export function titleFromFile(name: string) {
  const base = name.replace(/\.[^.]+$/, "").replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim();
  return base ? base[0]!.toUpperCase() + base.slice(1) : "";
}

const PARALLEL_PARTS = 4;
const PART_TRIES = 3;

/** PUTs bytes to a signed storage URL, reporting bytes sent. Resolves with the ETag storage returns. */
export function putBytes(url: string, body: Blob, contentType: string | null, onSent: (bytes: number) => void, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    if (contentType) xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => onSent(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onSent(body.size);
        resolve(xhr.getResponseHeader("ETag") ?? "");
      } else reject(new ApiError(`Storage refused the upload (${xhr.status}).`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("The upload lost its connection.", 0));
    xhr.ontimeout = xhr.onerror;
    const stopped = () => reject(new ApiError("The upload was stopped.", 400));
    if (signal?.aborted) return stopped();
    xhr.onabort = stopped;
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

async function withRetries<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      // 4xx other than 408/429 won't get better by retrying (an expired link, a bad request).
      const status = e instanceof ApiError ? e.status : 0;
      if (attempt >= PART_TRIES || (status >= 400 && status < 500 && status !== 408 && status !== 429)) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
    }
  }
}

export type UploadStart = { mode: "single"; url: string } | { mode: "multipart"; partSize: number; urls: string[] };
export type UploadPart = { partNumber: number; etag: string };
/** Sends a file to the links the server gave for it. Resolves with the parts of a big one, which the server then joins. */
export async function putFile(start: UploadStart, file: File, contentType: string, onProgress?: (pct: number) => void, signal?: AbortSignal): Promise<UploadPart[]> {
  const sent = new Map<number, number>();
  const report = () => onProgress?.(Math.min(100, ([...sent.values()].reduce((a, b) => a + b, 0) / file.size) * 100));
  if (start.mode === "single") {
    await withRetries(() => putBytes(start.url, file, contentType, (n) => (sent.set(1, n), report()), signal));
    return [];
  }
  const parts: UploadPart[] = [];
  let next = 0;
  const worker = async () => {
    while (next < start.urls.length) {
      const i = next++;
      const part = file.slice(i * start.partSize, Math.min(file.size, (i + 1) * start.partSize));
      const etag = await withRetries(() => putBytes(start.urls[i]!, part, null, (n) => (sent.set(i, n), report()), signal));
      if (!etag) throw new ApiError("Storage didn't confirm a part of the upload. Check the bucket's CORS settings.", 0);
      parts.push({ partNumber: i + 1, etag });
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, start.urls.length) }, worker));
  return parts;
}

/** Uploads straight from the browser to private storage, then records it on the movie. */
export async function uploadFile(
  batch: Pick<Batch, "id">,
  kind: "video" | "thumbnail",
  file: File,
  meta: Partial<VideoMeta>,
  onProgress?: (pct: number) => void,
) {
  const contentType = file.type || (kind === "video" ? "video/mp4" : "image/jpeg");
  const start = await api.startUpload({ batchId: batch.id, kind, name: file.name, size: file.size, contentType });
  try {
    const parts = await putFile(start, file, contentType, onProgress);
    if (start.mode === "multipart") await api.completeUpload({ batchId: batch.id, key: start.key, uploadId: start.uploadId, parts });
  } catch (e) {
    if (start.mode === "multipart") void api.abortUpload({ batchId: batch.id, key: start.key, uploadId: start.uploadId }).catch(() => undefined);
    throw e;
  }
  return api.attachFile(batch.id, { kind, pathname: start.key, name: file.name, ...meta });
}
