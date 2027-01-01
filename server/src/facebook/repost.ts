import { abortMultipart, blobInfo, completeMultipart, deleteBlobs, IMAGE_TYPES, newKey, putObject, readAll, readRange, SINGLE_PUT_MAX, startMultipart, storageReady, storedFileProblem, StorageError } from "../batches/media.js";
import { createBatch, deleteBatchRow, getBatch, updateBatch, type Batch, type PostFormat } from "../batches/repository.js";
import { one } from "../db.js";
import { currentWorkspace } from "../workspace.js";
import { facebookFile, readFacebook } from "../youtube/facebookFile.js";
import { facebookStatus, PublishError } from "./publish.js";
import { listFrames, ThumbError, tokenFor, videoOnPage } from "./thumbnails.js";

/**
 * "Repost": a video that is already on the Page becomes a new movie with the same file, ready to post again as a new
 * post. Nothing is posted here: the usual publish call does that, so every check and limit of posting applies.
 * The file is the original while it is still kept, otherwise Facebook's own copy. The first post is not touched.
 */
export const REPOST_MAX_BYTES = 1024 ** 3; // copied within one request
const COPY_BUDGET_MS = Number(process.env.REPOST_COPY_BUDGET_MS) || 240_000; // env override is for tests
const TOO_LARGE = "This video is too large to copy from here. Upload its file as a new post instead.";

export interface RepostAsk {
  kind: PostFormat;
  title: string;
  caption: string;
}

type Read = (from: number, to: number) => Promise<Blob>;

/** Copies `size` bytes into private storage, a part at a time, so a large video never sits in memory whole. */
async function store(key: string, size: number, read: Read, startedAt: number) {
  if (size <= SINGLE_PUT_MAX) return putObject(key, new Uint8Array(await (await read(0, size - 1)).arrayBuffer()), "video/mp4");
  const up = await startMultipart(key, "video/mp4", size);
  try {
    const parts: { partNumber: number; etag: string }[] = [];
    for (const [i, url] of up.urls.entries()) {
      if (Date.now() - startedAt > COPY_BUDGET_MS) throw new PublishError(TOO_LARGE, 413);
      const from = i * up.partSize;
      const res = await fetch(url, { method: "PUT", body: await read(from, Math.min(size, from + up.partSize) - 1) });
      const etag = res.headers.get("etag");
      if (!res.ok || !etag) throw new StorageError(`Saving the video failed (storage ${res.status}).`);
      parts.push({ partNumber: i + 1, etag });
    }
    await completeMultipart(key, up.uploadId, parts);
  } catch (e) {
    await abortMultipart(key, up.uploadId);
    throw e;
  }
}

/** The movie this video was posted from, when it was posted here. */
async function movieOf(pageId: string, videoId: string): Promise<Batch | null> {
  const b = await one<{ id: string }>("SELECT id FROM batches WHERE page_id = $1 AND fb_video_id = $2 AND workspace_id = $3 LIMIT 1", [pageId, videoId, currentWorkspace()]);
  return b ? getBatch(b.id) : null;
}

/** Where the bytes come from: the kept original first, as it is the better file. */
async function sourceOf(pageId: string, videoId: string, movie: Batch | null): Promise<{ bytes: number; read: Read }> {
  if (movie?.videoPath && movie.videoBytes && !storedFileProblem("video", await blobInfo(movie.videoPath), movie.videoBytes)) {
    const path = movie.videoPath;
    return { bytes: movie.videoBytes, read: (from, to) => readRange(path, from, to) };
  }
  try {
    const f = await facebookFile(pageId, videoId);
    return { bytes: f.bytes, read: (from, to) => readFacebook(pageId, videoId, from, to, f.bytes) };
  } catch (e) {
    if (e instanceof ThumbError && e.status === 404) throw new PublishError("Facebook doesn't offer this video's file. Upload the file as a new post instead.", 409);
    throw e;
  }
}

/** The cover the first post has: the movie's own picture, otherwise the one Facebook shows. Without one, Facebook picks a frame. */
async function coverOf(pageId: string, videoId: string, movie: Batch | null): Promise<Blob | null> {
  try {
    if (movie?.thumbPath) return await readAll(movie.thumbPath);
    const frame = (await listFrames(pageId, videoId)).find((f) => f.isPreferred);
    if (!frame) return null;
    const res = await fetch(frame.uri, { signal: AbortSignal.timeout(30_000) });
    const img = res.ok ? await res.blob() : null;
    return img && IMAGE_TYPES.includes(img.type) && img.size <= 10 * 1024 ** 2 ? img : null;
  } catch {
    return null;
  }
}

export async function prepareRepost(pageId: string, videoId: string, ask: RepostAsk, userId: string): Promise<Batch> {
  const startedAt = Date.now();
  if (!storageReady()) throw new PublishError("File storage is not set up yet.", 503);
  const remote = await videoOnPage(pageId, videoId, await tokenFor(pageId));
  const movie = await movieOf(pageId, videoId);
  if (movie && movie.status !== "published") throw new PublishError("This video isn't live on Facebook yet.", 409);
  const seconds = movie?.durationSec ?? remote.length ?? null;
  // Facebook lists every video as a Reel now, whatever its length, but its Reels upload still takes 3 to 90 seconds only.
  // Anything else goes up as a regular video, which has no such limit; Facebook shows it as a Reel all the same.
  const asked = movie?.format ?? ask.kind;
  const format: PostFormat = asked === "reel" && seconds !== null && (seconds < 3 || seconds > 90) ? "video" : asked;
  const source = await sourceOf(pageId, videoId, movie);
  if (source.bytes > REPOST_MAX_BYTES) throw new PublishError(TOO_LARGE, 413);

  const b = await createBatch({ title: ask.title, format, durationSec: seconds, width: movie?.width ?? null, height: movie?.height ?? null, uploadedBy: userId });
  const videoPath = newKey(b.id, `${b.id}.mp4`);
  let thumbPath: string | null = null;
  try {
    await store(videoPath, source.bytes, source.read, startedAt);
    const cover = await coverOf(pageId, videoId, movie);
    if (cover) {
      const ext = cover.type === "image/png" ? "png" : cover.type === "image/webp" ? "webp" : "jpg";
      const key = newKey(b.id, `thumbnail.${ext}`);
      await putObject(key, new Uint8Array(await cover.arrayBuffer()), cover.type);
      thumbPath = key;
    }
    return await updateBatch(b.id, {
      pageId,
      videoPath,
      videoName: `${b.id}.mp4`,
      videoBytes: source.bytes,
      thumbPath,
      thumbName: thumbPath ? thumbPath.split("/").pop()! : null,
      caption: ask.caption,
      hashtags: [],
      status: "in_progress",
    });
  } catch (e) {
    await deleteBlobs([videoPath, thumbPath]);
    await deleteBatchRow(b.id);
    throw e;
  }
}

/**
 * The same for a movie Facebook no longer has (deleted or taken down): a new movie with its title, caption, hashtags
 * and thumbnail, to post again from its own page. The video comes along only while it is still stored here; it is
 * deleted once Facebook has it, so most often the person chooses the file again on the new movie's page.
 */
export async function repostRemoved(movie: Batch, userId: string): Promise<Batch> {
  const startedAt = Date.now();
  if (!storageReady()) throw new PublishError("File storage is not set up yet.", 503);
  if (!movie.pageId) throw new PublishError("This movie was never posted.", 409);
  const gone = movie.status === "removed" || (movie.status === "published" && (await facebookStatus(movie)).state === "missing");
  if (!gone) throw new PublishError(movie.status === "published" ? "Facebook still has this video. Repost it from Content › Published." : "This movie isn't on Facebook.", 409);
  const kept = movie.videoPath && movie.videoBytes && movie.videoBytes <= REPOST_MAX_BYTES && !storedFileProblem("video", await blobInfo(movie.videoPath), movie.videoBytes) ? { path: movie.videoPath, bytes: movie.videoBytes } : null;

  const b = await createBatch({ title: movie.title, format: movie.format, durationSec: kept ? movie.durationSec : null, width: kept ? movie.width : null, height: kept ? movie.height : null, uploadedBy: userId });
  let videoPath: string | null = null;
  let thumbPath: string | null = null;
  try {
    if (kept) {
      videoPath = newKey(b.id, movie.videoName ?? `${b.id}.mp4`);
      await store(videoPath, kept.bytes, (from, to) => readRange(kept.path, from, to), startedAt);
    }
    const cover = movie.thumbPath ? await readAll(movie.thumbPath).catch(() => null) : null;
    if (cover && IMAGE_TYPES.includes(cover.type)) {
      thumbPath = newKey(b.id, movie.thumbName ?? "thumbnail.jpg");
      await putObject(thumbPath, new Uint8Array(await cover.arrayBuffer()), cover.type);
    }
    return await updateBatch(b.id, {
      pageId: movie.pageId,
      ...(videoPath ? { videoPath, videoName: movie.videoName ?? `${b.id}.mp4`, videoBytes: kept!.bytes } : {}),
      ...(thumbPath ? { thumbPath, thumbName: movie.thumbName ?? "thumbnail.jpg" } : {}),
      description: movie.description,
      caption: movie.caption,
      hashtags: movie.hashtags,
      status: "in_progress",
    });
  } catch (e) {
    await deleteBlobs([videoPath, thumbPath]);
    await deleteBatchRow(b.id);
    throw e;
  }
}
