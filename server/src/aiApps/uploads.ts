import { blobInfo, deleteBlobs, newKey, readBuffer, readRange, signedPut, storageReady, storedFileProblem } from "../batches/media.js";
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
}

export async function startUpload(c: Connection, pageId: string, f: { title: string; fileName: string; bytes: number; type: FileType; format: Row["format"] }) {
  if (!storageReady()) throw new AiToolError("File storage is not set up yet.");
  const path = newKey("", f.fileName, "ai-uploads/");
  const url = await signedPut(path);
  // Written down before the link is handed out: a file whose row is missing would never be cleaned up.
  const r = (await one<{ id: string }>(
    "INSERT INTO ai_uploads (connection_id, workspace_id, page_id, path, title, file_name, format, bytes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
    [c.id, c.workspaceId, pageId, path, f.title, f.fileName, f.format, f.bytes],
  ))!;
  return {
    transfer_id: r.id,
    method: "PUT",
    url,
    headers: { "Content-Type": MIME[f.type] },
    link_works_for_hours: LINK_HOURS,
    next_step: "Send the file's bytes to this url in one PUT request with exactly these headers. Then call finish_upload. If finish_upload gives an empty or unclear error, call it again with the same transfer_id: one file never becomes two. The url lets anyone who has it write this one file, so don't show or share it.",
  };
}

const findUpload = (c: Connection, pageId: string, id: string) =>
  one<Row>("SELECT * FROM ai_uploads WHERE id = $1 AND connection_id = $2 AND workspace_id = $3 AND page_id = $4 AND created_at > now() - make_interval(hours => $5)", [id, c.id, c.workspaceId, pageId, KEEP_HOURS - 1]);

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
  const find = () => findUpload(c, pageId, transferId);
  const f = await find();
  if (!f) throw new AiToolError("There is no such upload, or it is more than a day old. Start again with start_upload.");
  const said = (id: string) => ({ upload_id: id, title: f.title, format: f.format, next_step: "Use upload_id in publish_video, publish_reel, youtube_publish_video or instagram_publish_upload. The movie is also in Page Manager, under Uploads." });
  if (f.batch_id) return said(f.batch_id);
  if (f.format === "image") {
    const { mime, bytes } = await readImage(f);
    return { image_id: f.id, title: f.title, type: mime, bytes: bytes.length, works_for_hours: KEEP_HOURS - 1, next_step: "Use image_id where a tool takes one: publish_photo and schedule_post (image_ids), instagram_publish_photo (image_ids, JPEG), publish_video and publish_reel (thumbnail_id), update_video_thumbnail and youtube_set_thumbnail (image_id), instagram_publish_reel and instagram_publish_upload (cover_id, JPEG). Only for this Page." };
  }
  const { format } = f;

  const bytes = Number(f.bytes);
  const info = await blobInfo(f.path);
  if (!info) throw new AiToolError("The file hasn't arrived. Send it to the url from start_upload first.");
  if (info.size !== bytes) throw new AiToolError(`The file isn't complete: ${info.size} of ${bytes} bytes arrived. Send it again.`);
  if (storedFileProblem("video", info, bytes)) throw new AiToolError("Storage didn't get it as an MP4 video. Send it again with the header Content-Type: video/mp4.");
  const start = Buffer.from(await (await readRange(f.path, 0, 15)).arrayBuffer());
  if (!mediaType("video", start)) throw new AiToolError("The video must be an MP4 file.");

  const b = await createBatch({ title: f.title, format, durationSec: null, width: null, height: null, uploadedBy: userId });
  await updateBatch(b.id, { pageId, videoPath: f.path, videoName: f.file_name, videoBytes: bytes });
  // Two calls at once: the first one's movie stays.
  if ((await q("UPDATE ai_uploads SET batch_id = $2 WHERE id = $1 AND batch_id IS NULL RETURNING id", [f.id, b.id])).length) return said(b.id);
  await deleteBatchRow(b.id);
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

/**
 * An image sent with start_upload, for one request. Each request gets a copy of its own: what the person sees and approves
 * can't be swapped through the link, and one image can serve several requests.
 */
export async function uploadedImage(c: Connection, pageId: string, id: string): Promise<Media> {
  const f = await findUpload(c, pageId, id);
  if (!f || f.format !== "image") throw new AiToolError("There is no such image for this Page, or it is more than a day old. Send it again with start_upload.");
  return keep(c, "image", (await readImage(f)).bytes);
}

/** Deletes files that never became a movie, images included. A row goes only after its file, so a failed delete is tried again. */
export async function cleanUploads(limit = 100): Promise<void> {
  await q("DELETE FROM ai_uploads WHERE batch_id IS NOT NULL AND created_at < now() - make_interval(hours => $1)", [KEEP_HOURS]);
  for (const f of await q<{ id: string; path: string }>("SELECT id, path FROM ai_uploads WHERE batch_id IS NULL AND created_at < now() - make_interval(hours => $1) ORDER BY created_at LIMIT $2", [KEEP_HOURS, limit])) {
    try {
      await deleteBlobs([f.path], { throwOnError: true });
      await q("DELETE FROM ai_uploads WHERE id = $1 AND batch_id IS NULL", [f.id]);
    } catch (e) {
      console.warn("AI app upload clean-up failed:", e instanceof Error ? e.message : e);
    }
  }
}
