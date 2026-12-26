import { playLink } from "./playLink.js";
import { ThumbError, videoPlayLink } from "./thumbnails.js";

/**
 * Passes one of the Page's published videos through this server, a piece at a time. The thumbnail maker needs it:
 * a browser lets a page copy frames only from a video the page's own site serves, and Facebook's link is another site.
 * The link comes from Facebook, never from the request, and only Facebook's media servers are ever asked.
 */
export const PIECE = 4 * 1024 ** 2; // under Vercel's 4.5 MB response limit; players ask for the next piece
const LINK_MS = 10 * 60_000; // one scrub asks for many pieces; Facebook's links live for hours
const LINKS_KEPT = 200;
const links = new Map<string, { url: string; until: number }>();

/** The piece to ask for. Anything that isn't one plain range starts from the beginning. */
export function pieceOf(header: unknown): string {
  const m = typeof header === "string" ? /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header) : null;
  if (m && !m[1] && m[2]) return `bytes=-${Math.min(Number(m[2]), PIECE)}`;
  const start = Number(m?.[1] || 0);
  const end = m?.[1] && m[2] ? Number(m[2]) : Infinity;
  return `bytes=${start}-${Math.min(end, start + PIECE - 1)}`;
}

/** Asks Facebook's media servers, following a redirect only to another of them. */
async function ask(url: string, range: string): Promise<Response> {
  let to = url;
  for (let hop = 0; hop < 3; hop++) {
    const r = await fetch(to, { headers: { range, "accept-encoding": "identity" }, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    if (r.status < 300 || r.status >= 400) return r;
    await r.body?.cancel();
    const next = playLink(new URL(r.headers.get("location") ?? "", to).href);
    if (!next) break;
    to = next;
  }
  throw new ThumbError("Facebook didn't send the video. Try again.", 502);
}

export async function openPageVideo(pageId: string, videoId: string, rangeHeader: unknown): Promise<Response> {
  const key = `${pageId} ${videoId}`;
  const range = pieceOf(rangeHeader);
  for (const last of [false, true]) {
    let link = links.get(key);
    const kept = !!link && link.until > Date.now();
    if (!link || !kept) {
      link = { url: await videoPlayLink(pageId, videoId), until: Date.now() + LINK_MS };
      links.delete(key);
      links.set(key, link);
      if (links.size > LINKS_KEPT) links.delete(links.keys().next().value!);
    }
    let r: Response;
    try {
      r = await ask(link.url, range);
    } catch (e) {
      throw e instanceof ThumbError ? e : new ThumbError("Facebook didn't send the video. Try again.", 502);
    }
    if (r.status === 206 && r.body && r.headers.get("content-type")?.startsWith("video/")) return r;
    await r.body?.cancel();
    if (r.status === 416) throw new ThumbError("That part of the video doesn't exist.", 416);
    links.delete(key);
    if (last || !kept) break; // a link kept from before may have expired: one more try with a fresh one
  }
  throw new ThumbError("Facebook didn't send the video. Try again.", 502);
}
