import crypto from "node:crypto";

/**
 * Rules for Kling motion control that need no database or network, so they can be tested on their own.
 * Limits are AI Gateway's published input limits for klingai/kling-v3.0-motion-control (Dec 2026).
 */

export const MOTION_MODEL = "klingai/kling-v3.0-motion-control";
export const CLIP_TYPES = ["video/mp4", "video/quicktime"] as const;
export const CLIP_MAX_BYTES = 100 * 1024 ** 2;
export const CLIP_MIN_SEC = 3;
/**
 * Longest clip sent to Kling: 15 s when the pose and length follow the clip (Kling itself allows 30; the app keeps
 * videos short and cheap), 10 s when they follow the picture. The browser cuts longer clips to the chosen part.
 */
export const clipMaxSec = (orientation: Orientation) => (orientation === "video" ? 15 : 10);
export const CLIP_MIN_PX = 340;
export const CLIP_MAX_PX = 3850;
export const PROMPT_MAX = 2500;
export const PICTURE_MAX_BYTES = 10 * 1024 ** 2;

export type Orientation = "video" | "image";
export type Mode = "std" | "pro";

/** Per-second prices used when AI Gateway's model list can't be read (its published rates, Dec 2026). */
export const FALLBACK_PRICES: Record<Mode, number> = { std: 0.126, pro: 0.168 };

/** What is wrong with a clip before anything is sent, in plain words, or null when it fits. */
export function clipProblem(c: { sec: number | null; width: number | null; height: number | null; bytes: number }, orientation: Orientation): string | null {
  if (c.bytes <= 0) return "The clip is empty. Choose it again.";
  if (c.bytes > CLIP_MAX_BYTES) return "The clip is over 100 MB. Trim or compress it first.";
  if (c.sec == null) return "Couldn't read the clip's length. Try an MP4 file.";
  if (c.sec < CLIP_MIN_SEC) return `The clip is ${fmtSec(c.sec)}. Kling needs at least 3 seconds.`;
  const max = clipMaxSec(orientation);
  if (c.sec > max + 0.1)
    return orientation === "video"
      ? `The clip is ${fmtSec(c.sec)}. Keep up to 15 seconds of it.`
      : `The clip is ${fmtSec(c.sec)}. When the pose follows the picture, Kling takes up to 10 seconds. Keep a shorter part, or let the pose follow the clip.`;
  if (c.width != null && c.height != null) {
    const small = Math.min(c.width, c.height);
    const big = Math.max(c.width, c.height);
    if (small < CLIP_MIN_PX) return `The clip is ${c.width}×${c.height}. Kling needs at least 340 pixels on each side.`;
    if (big > CLIP_MAX_PX) return `The clip is ${c.width}×${c.height}. Kling takes at most 3850 pixels on a side.`;
  }
  return null;
}

const fmtSec = (s: number) => `${Math.round(s * 10) / 10} seconds`;

/** Seconds Kling will bill for: the clip's length, capped by the orientation's maximum, rounded up. */
export const billedSeconds = (sec: number, orientation: Orientation) => Math.ceil(Math.min(sec, clipMaxSec(orientation)) - 1e-9);

export const estimateUsd = (sec: number, orientation: Orientation, perSecond: number) => Math.round(billedSeconds(sec, orientation) * perSecond * 10_000) / 10_000;

/** Reads per-second prices from AI Gateway's model entry; anything missing falls back to the published rates. */
export function pricesFromModelEntry(entry: unknown): Record<Mode, number> {
  const out = { ...FALLBACK_PRICES };
  const rows = (entry as { pricing?: { video_duration_pricing?: { mode?: string; cost_per_second?: string }[] } } | null)?.pricing?.video_duration_pricing;
  for (const r of Array.isArray(rows) ? rows : []) {
    const n = Number(r.cost_per_second);
    if ((r.mode === "std" || r.mode === "pro") && Number.isFinite(n) && n > 0 && n < 10) out[r.mode] = n;
  }
  return out;
}

/** Kling takes JPEG or PNG pictures only. */
export const pictureUsable = (mime: string | null) => mime === "image/jpeg" || mime === "image/png";

/** Reads a JPEG's or PNG's pixel size from its first bytes (the JPEG frame header can sit after a large EXIF block). */
export function imageSize(b: Buffer): { width: number; height: number } | null {
  if (b.length >= 24 && b[0] === 0x89 && b.subarray(1, 4).toString("ascii") === "PNG") return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const m = b[i + 1]!;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    if (m === 0xff) i++;
    else if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) i += 2;
    else i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

/** Kling's picture limits: at least 300 px on each side, between 2:5 and 5:2. Null when the picture is fine. */
export function pictureProblem(size: { width: number; height: number } | null): string | null {
  if (!size || !size.width || !size.height) return "Couldn't read that picture's size. Save it again as JPEG or PNG.";
  if (Math.min(size.width, size.height) < 300) return "The picture must be at least 300 pixels on each side.";
  const r = size.width / size.height;
  if (r < 0.4 || r > 2.5) return "The picture is too tall or too wide. Keep it between 2:5 and 5:2.";
  return null;
}

/**
 * Checks AI Gateway's webhook signature: header `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`,
 * compared in constant time and refused when older than `toleranceSec`.
 */
export function verifyGatewaySignature(header: string | undefined, raw: Buffer, secret: string | null | undefined, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isInteger(t) || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) return false;
  if (Math.abs(nowSec - t) > toleranceSec) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.`).update(raw).digest();
  const given = Buffer.from(v1, "hex");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** A reported cost in AI Gateway's provider metadata, if it gives one; otherwise null (the estimate stands). */
export function reportedCost(meta: unknown): number | null {
  const g = (meta as { gateway?: Record<string, unknown> } | null | undefined)?.gateway;
  if (!g) return null;
  for (const key of ["cost", "totalCost", "marketCost"]) {
    const n = Number(g[key]);
    if (g[key] != null && Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

/** Plain-words version of what Kling or AI Gateway said went wrong. */
export function friendlyMotionError(message: string): string {
  const m = message.toLowerCase();
  if (/insufficient|credit|balance|payment required|402/.test(m)) return "Making videos needs AI Gateway credit. Add at least $10 in the Vercel dashboard: AI Gateway → Top up.";
  if (/rate.?limit|429|too many/.test(m)) return "AI Gateway is busy. Wait a minute and try again.";
  if (/(person|human|body|subject).*(not|no|fail)|detect/.test(m))
    return "Kling couldn't use this clip: it needs one continuous shot with a person in it, at least 3 seconds long.";
  if (/sensitive|moderation|policy|safety|risk/.test(m)) return "Kling refused this request under its content rules. Try another picture or clip.";
  return `Kling couldn't make the video: ${message.slice(0, 300)}`;
}

export const AI_LABEL = "#AIGenerated";
/** Keeps #AIGenerated when the movie already carried it (motion videos start with it). */
export function keepAiLabel(next: string[], before: string[]): string[] {
  const had = before.some((t) => t.toLowerCase() === AI_LABEL.toLowerCase());
  return had && !next.some((t) => t.toLowerCase() === AI_LABEL.toLowerCase()) ? [...next, AI_LABEL] : next;
}
