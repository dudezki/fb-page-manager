import { createHash } from "node:crypto";
import { openPageVideo, PIECE } from "../facebook/videoFile.js";

/**
 * Facebook's own copy of a published video, read in pieces to send on to YouTube. Facebook makes new links, and may one
 * day hand out another version of the video, so its size and first bytes say whether it is still the same file.
 */
const SAMPLE = 64 * 1024;
const AT_ONCE = 4;

/** Facebook now gives a different file than the one the upload started with. */
export class FileChanged extends Error {}

export interface FacebookFile {
  bytes: number;
  fingerprint: string;
}

async function piece(pageId: string, videoId: string, from: number, to: number): Promise<{ part: Buffer<ArrayBuffer>; total: number }> {
  const r = await openPageVideo(pageId, videoId, `bytes=${from}-${to}`);
  const part = Buffer.from(await r.arrayBuffer());
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get("content-range") ?? "");
  if (!m || Number(m[1]) !== from || part.length !== Number(m[2]) - from + 1) throw new Error("Facebook sent an unexpected part of the video.");
  return { part, total: Number(m[3]) };
}

/** Fails with 404 when Facebook has no file for the video. */
export async function facebookFile(pageId: string, videoId: string): Promise<FacebookFile> {
  const { part, total } = await piece(pageId, videoId, 0, SAMPLE - 1);
  return { bytes: total, fingerprint: createHash("sha256").update(part).digest("hex") };
}

/** Bytes [from, to] inclusive. `onRead` is told how many have come in. */
export async function readFacebook(pageId: string, videoId: string, from: number, to: number, total: number, onRead?: (bytes: number) => void): Promise<Blob> {
  const starts = Array.from({ length: Math.ceil((to - from + 1) / PIECE) }, (_, i) => from + i * PIECE);
  const parts: Buffer<ArrayBuffer>[] = [];
  let read = 0;
  for (let i = 0; i < starts.length; i += AT_ONCE) {
    const got = await Promise.all(
      starts.slice(i, i + AT_ONCE).map(async (start) => {
        const end = Math.min(start + PIECE - 1, to);
        const p = await piece(pageId, videoId, start, end);
        if (p.total !== total) throw new FileChanged();
        if (p.part.length !== end - start + 1) throw new Error("Facebook sent less of the video than asked.");
        onRead?.((read += p.part.length));
        return p.part;
      }),
    );
    parts.push(...got);
  }
  return new Blob(parts);
}
