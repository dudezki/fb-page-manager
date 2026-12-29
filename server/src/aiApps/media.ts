import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { deleteBlobs, putObject, readBuffer } from "../batches/media.js";
import { one, q } from "../db.js";
import { imageMime } from "../facebook/imageModels.js";
import type { Connection } from "./connections.js";
import { safeFetch } from "./safeFetch.js";

/**
 * Files an AI app hands over. ChatGPT passes a file as a short-lived download link; the file is fetched at once, checked
 * by its own bytes (never by what the link says it is), and kept in the private bucket until it is used or a day is over.
 */

export class MediaError extends Error {}

export const MAX_IMAGE_BYTES = 10 * 1024 ** 2; // what Facebook takes for a photo
export const MAX_AI_VIDEO_BYTES = 100 * 1024 ** 2; // held in memory while it is saved
const KEEP_HOURS = 24;

/** The shape ChatGPT fills in for a parameter named in `openai/fileParams`. All four must be declared, as objects of this form. */
export const FileParam = z.object({
  download_url: z.string().max(4000).describe("Temporary link to the file, filled in by the app."),
  file_id: z.string().max(300).describe("The file's id in the app."),
  mime_type: z.string().max(100).optional(),
  file_name: z.string().max(300).optional(),
});

export interface Media {
  id: string;
  path: string;
  mime: string;
  bytes: number;
  sha256: string;
}

const fromRow = (r: Record<string, unknown>): Media => ({ id: r.id as string, path: r.path as string, mime: r.mime as string, bytes: Number(r.bytes), sha256: r.sha256 as string });

/** What the bytes are, or null when it's nothing Facebook takes. */
export function mediaType(kind: "image" | "video", b: Buffer): string | null {
  if (kind === "video") return b.length > 12 && b.toString("latin1", 4, 8) === "ftyp" ? "video/mp4" : null;
  const mime = imageMime(b);
  return mime === "image/jpeg" || mime === "image/png" ? mime : null;
}

type Fetcher = typeof safeFetch;
let fetcher: Fetcher = safeFetch;
/** For tests, which have no public address to download from. */
export const useFetcher = (f: Fetcher | null) => (fetcher = f ?? safeFetch);

let videosComingIn = 0;
/** One video at a time per server instance: each is held in memory while it is saved. */
export async function saveMedia(c: Connection, kind: "image" | "video", address: string): Promise<Media> {
  if (kind === "image") return save(c, kind, address);
  if (videosComingIn) throw new MediaError("Another video is still coming in. Try again in a minute.");
  videosComingIn++;
  try {
    return await save(c, kind, address);
  } finally {
    videosComingIn--;
  }
}

async function save(c: Connection, kind: "image" | "video", address: string): Promise<Media> {
  const image = kind === "image";
  const bytes = await fetcher(address, { maxBytes: image ? MAX_IMAGE_BYTES : MAX_AI_VIDEO_BYTES, timeoutMs: image ? 30_000 : 90_000, redirects: 3 });
  return keep(c, kind, bytes);
}

/** Keeps bytes that already arrived, as a file of their own for one request. */
export async function keep(c: Connection, kind: "image" | "video", bytes: Buffer): Promise<Media> {
  const mime = mediaType(kind, bytes);
  if (!mime) throw new MediaError(kind === "image" ? "Facebook takes JPEG or PNG photos, and this file is neither." : "The video must be an MP4 file.");
  const id = randomUUID();
  const path = `ai-media/${id}.${mime.split("/")[1]}`;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  // Written down first: a file whose row is missing would never be cleaned up.
  const r = await one<Record<string, unknown>>(
    "INSERT INTO ai_media (id, connection_id, workspace_id, path, mime, bytes, sha256, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(hours => $8)) RETURNING *",
    [id, c.id, c.workspaceId, path, mime, bytes.length, sha256, KEEP_HOURS],
  );
  await putObject(path, bytes, mime);
  return fromRow(r!);
}

/** A copy of the picture that is there now, to show beside the new one. Null when it can't be had: that never stops a change. */
export async function pictureNow(c: Connection, address: string): Promise<Media | null> {
  try {
    return await saveMedia(c, "image", address);
  } catch (e) {
    console.warn("[ai apps] no copy of the current picture:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Files of one workspace, in the order asked for. Throws when one is gone. */
export async function mediaOf(workspaceId: string, ids: string[]): Promise<Media[]> {
  const rows = (await q<Record<string, unknown>>("SELECT * FROM ai_media WHERE id = ANY($1::uuid[]) AND workspace_id = $2 AND expires_at > now()", [ids, workspaceId])).map(fromRow);
  return ids.map((id) => {
    const m = rows.find((r) => r.id === id);
    if (!m) throw new MediaError("A file for this post has expired. Send it again.");
    return m;
  });
}

export const mediaBytes = async (m: Media) => Buffer.from(await readBuffer(m.path));

/** The file now belongs to something else (a movie), which looks after it from here. */
export const handOver = (m: Media) => q("DELETE FROM ai_media WHERE id = $1", [m.id]);

/** Deletes files that have run out, and those of requests that are settled. Safe to repeat: a row goes only after its file. */
export async function cleanMedia(limit = 100): Promise<number> {
  const old = await q<{ id: string; path: string }>(
    `SELECT m.id, m.path FROM ai_media m WHERE m.expires_at < now()
       OR EXISTS (SELECT 1 FROM ai_actions a WHERE a.connection_id = m.connection_id AND a.status IN ('done','declined') AND a.input->'media' ? m.id::text)
     ORDER BY m.expires_at LIMIT $1`,
    [limit],
  );
  let gone = 0;
  for (const m of old) {
    try {
      await deleteBlobs([m.path], { throwOnError: true });
      await q("DELETE FROM ai_media WHERE id = $1", [m.id]);
      gone++;
    } catch (e) {
      console.warn("AI app file clean-up failed:", e instanceof Error ? e.message : e);
    }
  }
  return gone;
}
