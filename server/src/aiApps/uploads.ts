import { blobInfo, deleteBlobs, newKey, putObject, readBuffer, readRange, signedPut, storageReady, storedFileProblem } from "../batches/media.js";
import { createBatch, deleteBatchRow, updateBatch, type PostFormat } from "../batches/repository.js";
import { one, q } from "../db.js";
import type { Connection } from "./connections.js";
import { AiToolError } from "./facebook.js";
import { keep, MAX_IMAGE_BYTES, mediaType, type Media } from "./media.js";

/**
 * Files an AI app sends itself: it gets a signed link to put one file in private storage. Once it has arrived and was
 * checked, a video becomes a movie in Uploads, and an image can be named in the tools that take one. Nothing here
 * publishes anything.
 */

/** What storage takes in one go is a little under 5 GB. */
export const MAX_UPLOAD_BYTES = Math.floor(4.9 * 1024 ** 3);
/** How long the link works (batches/media.ts). */
const LINK_HOURS = 6;
/** Not finished by then, the file is deleted. */
const KEEP_HOURS = 24;

export const FILE_TYPES = ["mp4", "jpeg", "png"] as const;
type FileType = (typeof FILE_TYPES)[number];
const MIME: Record<FileType, string> = { mp4: "video/mp4", jpeg: "image/jpeg", png: "image/png" };

interface Row {
  id: string;
  page_id: string;
  path: string;
  title: string;
  file_name: string;
  format: PostFormat | "image";
  bytes: string;
  batch_id: string | null;
  /** A video's thumbnail, sent along with it. */
  thumb_path: string | null;
  thumb_name: string | null;
  thumb_bytes: string | null;
}

export interface NewFile {
  title: string;
  fileName: string;
  bytes: number;
  type: FileType;
  format: Row["format"];
  /** Only with a video: the picture that becomes the movie's thumbnail. */
  thumbnail?: { fileName: string; bytes: number; type: Exclude<FileType, "mp4"> };
}

export async function startUpload(c: Connection, pageId: string, f: NewFile) {
  if (!storageReady()) throw new AiToolError("File storage is not set up yet.");
  const path = newKey("", f.fileName, "ai-uploads/");
  const thumbPath = f.thumbnail ? newKey("", f.thumbnail.fileName, "ai-uploads/") : null;
  const [url, thumbUrl] = await Promise.all([signedPut(path), thumbPath ? signedPut(thumbPath) : null]);
  // Written down before the link is handed out: a file whose row is missing would never be cleaned up.
  const r = (await one<{ id: string }>(
    "INSERT INTO ai_uploads (connection_id, workspace_id, page_id, path, title, file_name, format, bytes, thumb_path, thumb_name, thumb_bytes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id",
    [c.id, c.workspaceId, pageId, path, f.title, f.fileName, f.format, f.bytes, thumbPath, f.thumbnail?.fileName ?? null, f.thumbnail?.bytes ?? null],
  ))!;
  return {
    transfer_id: r.id,
    file_name: f.fileName,
    method: "PUT",
    url,
    headers: { "Content-Type": MIME[f.type] },
    ...(f.thumbnail && thumbUrl ? { thumbnail: { file_name: f.thumbnail.fileName, method: "PUT", url: thumbUrl, headers: { "Content-Type": MIME[f.thumbnail.type] } } } : {}),
    link_works_for_hours: LINK_HOURS,
    next_step: `Send the file's bytes to this url in one PUT request with exactly these headers${f.thumbnail ? ", and the thumbnail's bytes to its own url the same way" : ""}. Then call finish_upload. If finish_upload gives an empty or unclear error, call it again with the same transfer_id: one file never becomes two. The url lets anyone who has it write this one file, so don't show or share it.`,
  };
}

/** `pageIds`: the upload has to be for one of these Pages. */
const findUpload = (c: Connection, pageIds: string[], id: string) =>
  one<Row>("SELECT * FROM ai_uploads WHERE id = $1 AND connection_id = $2 AND workspace_id = $3 AND page_id = ANY($4::text[]) AND created_at > now() - make_interval(hours => $5)", [id, c.id, c.workspaceId, pageIds, KEEP_HOURS - 1]);

/** Checks the file. Safe to repeat: one file never becomes two movies. */
export async function finishUpload(c: Connection, pageId: string, transferId: string, userId: string) {
  try {
    return await finish(c, pageId, transferId, userId);
  } catch (e) {
    if (e instanceof AiToolError) throw e;
    // Storage or the database didn't answer. The file is still there, so say that instead of a bare "went wrong".
    console.error("[ai apps] finish_upload:", e instanceof Error ? (e.stack ?? e.message) : e);
    throw new AiToolError("Page Manager couldn't check the file just now. The file isn't lost: call finish_upload again with the same transfer_id. One file never becomes two.");
  }
}

async function finish(c: Connection, pageId: string, transferId: string, userId: string) {
  const find = () => findUpload(c, [pageId], transferId);
  const f = await find();
  if (!f) throw new AiToolError("There is no such upload, or it is more than a day old. Start again with start_upload.");
  const said = (id: string) => ({
    upload_id: id,
    title: f.title,
    format: f.format,
    ...(f.thumb_path ? { thumbnail: "It is on the movie. Publishing uses it by itself: don't send it again and don't pass a thumbnail." } : {}),
    next_step: "Use upload_id in publish_video, publish_reel, youtube_publish_video or instagram_publish_upload. The movie is also in Page Manager, under Uploads.",
  });
  if (f.batch_id) return said(f.batch_id);
  if (f.format === "image") {
    const { mime, bytes } = await readImage(f);
    return { image_id: f.id, title: f.title, type: mime, bytes: bytes.length, works_for_hours: KEEP_HOURS - 1, next_step: "Use image_id where a tool takes one: publish_photo and schedule_post (image_ids), instagram_publish_photo (image_ids, JPEG), publish_video and publish_reel (thumbnail_id), update_video_thumbnail and youtube_set_thumbnail (image_id), instagram_publish_reel and instagram_publish_upload (cover_id, JPEG). It works for every Page of this connection, and for several requests." };
  }
  const { format } = f;

  const bytes = Number(f.bytes);
  const info = await blobInfo(f.path);
  if (!info) throw new AiToolError("The file hasn't arrived. Send it to the url from start_upload first.");
  if (info.size !== bytes) throw new AiToolError(`The file isn't complete: ${info.size} of ${bytes} bytes arrived. Send it again.`);
  if (storedFileProblem("video", info, bytes)) throw new AiToolError("Storage didn't get it as an MP4 video. Send it again with the header Content-Type: video/mp4.");
  const start = Buffer.from(await (await readRange(f.path, 0, 15)).arrayBuffer());
  if (!mediaType("video", start)) throw new AiToolError("The video must be an MP4 file.");
  // Checked before the movie is made: a video whose thumbnail is missing would go out without one.
  const picture = f.thumb_path ? await readThumbnail(f) : null;

  const b = await createBatch({ title: f.title, format, durationSec: null, width: null, height: null, uploadedBy: userId });
  // The movie gets a copy of its own, with the type read from the bytes: the link still works for hours.
  const thumb = picture && { thumbPath: newKey(b.id, f.thumb_name ?? "thumbnail"), thumbName: f.thumb_name ?? `thumbnail.${picture.mime.split("/")[1]}` };
  if (thumb) await putObject(thumb.thumbPath, picture.bytes, picture.mime);
  await updateBatch(b.id, { pageId, videoPath: f.path, videoName: f.file_name, videoBytes: bytes, ...thumb });
  // Two calls at once: the first one's movie stays.
  if ((await q("UPDATE ai_uploads SET batch_id = $2 WHERE id = $1 AND batch_id IS NULL RETURNING id", [f.id, b.id])).length) {
    await deleteBlobs([f.thumb_path]);
    return said(b.id);
  }
  await deleteBatchRow(b.id);
  await deleteBlobs([thumb?.thumbPath ?? null]);
  const other = (await find())?.batch_id;
  if (!other) throw new AiToolError("This upload was cleaned up at this very moment. Start again with start_upload.");
  return said(other);
}

/** The image as it is in storage now, checked: its link still works for hours, so it may have changed since the last look. */
async function readImage(f: Row): Promise<{ mime: string; bytes: Buffer }> {
  const expected = Number(f.bytes);
  const info = await blobInfo(f.path);
  if (!info) throw new AiToolError("The file hasn't arrived. Send it to the url from start_upload first.");
  // Before reading it: what the link was used for may be far larger than what was announced.
  if (info.size !== expected || info.size > MAX_IMAGE_BYTES) throw new AiToolError(`The file isn't the one announced: ${info.size} of ${expected} bytes arrived. Send it again.`);
  const bytes = Buffer.from(await readBuffer(f.path));
  const mime = mediaType("image", bytes);
  if (!mime) throw new AiToolError("The image must be a JPEG or PNG file.");
  return { mime, bytes };
}

/** A video's thumbnail as it is in storage now, checked the same way. */
async function readThumbnail(f: Row): Promise<{ mime: string; bytes: Buffer }> {
  const expected = Number(f.thumb_bytes);
  const info = await blobInfo(f.thumb_path!);
  if (!info) throw new AiToolError("The thumbnail hasn't arrived. Send it to the thumbnail's url from start_upload, then call finish_upload again.");
  if (info.size !== expected || info.size > MAX_IMAGE_BYTES) throw new AiToolError(`The thumbnail isn't the one announced: ${info.size} of ${expected} bytes arrived. Send it again, then call finish_upload again.`);
  const bytes = Buffer.from(await readBuffer(f.thumb_path!));
  const mime = mediaType("image", bytes);
  if (!mime) throw new AiToolError("The thumbnail must be a JPEG or PNG file. Send it again, then call finish_upload again.");
  return { mime, bytes };
}

/**
 * An image sent with start_upload, for one request. Each request gets a copy of its own: what the person sees and approves
 * can't be swapped through the link, and one image can serve several requests.
 */
export async function uploadedImage(c: Connection, pageIds: string[], id: string): Promise<Media> {
  const f = await findUpload(c, pageIds, id);
  if (!f || f.format !== "image") throw new AiToolError("There is no such image in this connection, or it is more than a day old. Send it again with start_upload.");
  return keep(c, "image", (await readImage(f)).bytes);
}

/** Deletes files that never became a movie, images included. A row goes only after its file, so a failed delete is tried again. */
export async function cleanUploads(limit = 100): Promise<void> {
  await q("DELETE FROM ai_uploads WHERE batch_id IS NOT NULL AND created_at < now() - make_interval(hours => $1)", [KEEP_HOURS]);
  for (const f of await q<{ id: string; path: string; thumb_path: string | null }>("SELECT id, path, thumb_path FROM ai_uploads WHERE batch_id IS NULL AND created_at < now() - make_interval(hours => $1) ORDER BY created_at LIMIT $2", [KEEP_HOURS, limit])) {
    try {
      await deleteBlobs([f.path, f.thumb_path], { throwOnError: true });
      await q("DELETE FROM ai_uploads WHERE id = $1 AND batch_id IS NULL", [f.id]);
    } catch (e) {
      console.warn("AI app upload clean-up failed:", e instanceof Error ? e.message : e);
    }
  }
}
