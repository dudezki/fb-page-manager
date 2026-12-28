import { blobInfo, deleteBlobs, newKey, readRange, signedPut, storageReady, storedFileProblem } from "../batches/media.js";
import { createBatch, deleteBatchRow, updateBatch, type PostFormat } from "../batches/repository.js";
import { one, q } from "../db.js";
import type { Connection } from "./connections.js";
import { AiToolError } from "./facebook.js";
import { mediaType } from "./media.js";

/**
 * Large videos from an AI app: it gets a signed link to put one file in private storage, and the file becomes a movie in
 * Uploads once it has arrived and was checked. Nothing here publishes anything.
 */

/** What storage takes in one go is a little under 5 GB. */
export const MAX_UPLOAD_BYTES = Math.floor(4.9 * 1024 ** 3);
/** How long the link works (batches/media.ts). */
const LINK_HOURS = 6;
/** Not finished by then, the file is deleted. */
const KEEP_HOURS = 24;

interface Row {
  id: string;
  page_id: string;
  path: string;
  title: string;
  file_name: string;
  format: PostFormat;
  bytes: string;
  batch_id: string | null;
}

export async function startUpload(c: Connection, pageId: string, f: { title: string; fileName: string; bytes: number; format: PostFormat }) {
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
    headers: { "Content-Type": "video/mp4" },
    link_works_for_hours: LINK_HOURS,
    next_step: "Send the file's bytes to this url in one PUT request with exactly these headers. Then call finish_upload. The url lets anyone who has it write this one file, so don't show or share it.",
  };
}

export async function finishUpload(c: Connection, pageId: string, transferId: string, userId: string) {
  const find = () => one<Row>("SELECT * FROM ai_uploads WHERE id = $1 AND connection_id = $2 AND workspace_id = $3 AND page_id = $4 AND created_at > now() - make_interval(hours => $5)", [transferId, c.id, c.workspaceId, pageId, KEEP_HOURS - 1]);
  const f = await find();
  if (!f) throw new AiToolError("There is no such upload, or it is more than a day old. Start again with start_upload.");
  const said = (id: string) => ({ upload_id: id, title: f.title, format: f.format, next_step: "Use upload_id in publish_video, publish_reel or youtube_publish_video. The movie is also in Page Manager, under Uploads." });
  if (f.batch_id) return said(f.batch_id);

  const bytes = Number(f.bytes);
  const info = await blobInfo(f.path);
  if (!info) throw new AiToolError("The file hasn't arrived. Send it to the url from start_upload first.");
  if (info.size !== bytes) throw new AiToolError(`The file isn't complete: ${info.size} of ${bytes} bytes arrived. Send it again.`);
  if (storedFileProblem("video", info, bytes)) throw new AiToolError("Storage didn't get it as an MP4 video. Send it again with the header Content-Type: video/mp4.");
  const start = Buffer.from(await (await readRange(f.path, 0, 15)).arrayBuffer());
  if (!mediaType("video", start)) throw new AiToolError("The video must be an MP4 file.");

  const b = await createBatch({ title: f.title, format: f.format, durationSec: null, width: null, height: null, uploadedBy: userId });
  await updateBatch(b.id, { pageId, videoPath: f.path, videoName: f.file_name, videoBytes: bytes });
  // Two calls at once: the first one's movie stays.
  if ((await q("UPDATE ai_uploads SET batch_id = $2 WHERE id = $1 AND batch_id IS NULL RETURNING id", [f.id, b.id])).length) return said(b.id);
  await deleteBatchRow(b.id);
  const other = (await find())?.batch_id;
  if (!other) throw new AiToolError("This upload was cleaned up at this very moment. Start again with start_upload.");
  return said(other);
}

/** Deletes files that never became a movie. A row goes only after its file, so a failed delete is tried again. */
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
