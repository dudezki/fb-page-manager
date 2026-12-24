import { randomUUID } from "node:crypto";
import { putObject, readBuffer, storageReady } from "../batches/media.js";
import { one, q } from "../db.js";
import { currentWorkspace, pageInWorkspace } from "../workspace.js";
import { imageMime } from "./imageModels.js";
import { insightsFor, sum } from "./insights.js";
import { thumbnailOf } from "./sharpThumbnail.js";
import { DAY_MS, measure, percentOf, rate, windowOf, WINDOW_DAYS, type Outcome, type Peer, type Total } from "./thumbnailMeasure.js";

/** Thumbnail results (Figma 73): what is saved for them, when each is worked out, and what the screens read. */

export type ThumbnailKind = "artwork" | "frame_text" | "frame" | "upload" | "earlier";
type Format = "reel" | "video";
/** The sync's metric for each format, so a total read at another moment continues the same line. */
const METRIC: Record<Format, string> = { reel: "blue_reels_play_count", video: "total_video_views" };
const MAX_IMAGE_BYTES = 10 * 1024 ** 2;
/** A kind of thumbnail is judged once this many of its changes have a result. */
export const MIN_RESULTS = 3;

// ---- Saving views ---------------------------------------------------------------------------------------

/** After a sync: keeps each video's running total, and reads the ones being measured that the sync no longer lists. */
export async function saveVideoViews(pageId: string, token: string, since: Date) {
  await q(
    `INSERT INTO video_views (video_id, page_id, format, at, views)
     SELECT id, page_id, format, synced_at, views FROM posts WHERE page_id = $1 AND synced_at >= $2 AND views IS NOT NULL
     ON CONFLICT DO NOTHING`,
    [pageId, since],
  );
  const left = await q<{ id: string; format: Format }>(
    `SELECT DISTINCT p.id, p.format FROM thumbnail_changes c JOIN posts p ON p.id = c.video_id
     WHERE c.page_id = $1 AND c.outcome IS NULL AND NOT EXISTS (SELECT 1 FROM video_views v WHERE v.video_id = p.id AND v.at >= $2)`,
    [pageId, since],
  );
  for (const v of left) await saveNow(pageId, v.id, v.format, token);
}

async function saveNow(pageId: string, videoId: string, format: Format, token: string) {
  const views = sum((await insightsFor(videoId, token, [METRIC[format]]))[METRIC[format]]);
  if (views === null) return;
  await q("INSERT INTO video_views (video_id, page_id, format, at, views) VALUES ($1, $2, $3, now(), $4) ON CONFLICT DO NOTHING", [videoId, pageId, format, views]);
}

// ---- Noting a change ------------------------------------------------------------------------------------

export interface ChangeNote {
  kind: ThumbnailKind;
  userId: string;
  artworkId?: string;
}

/**
 * Just before a thumbnail is replaced: takes a copy of it and saves the views so far. Returns what to call once
 * Facebook has taken the new one. Keeping the record never stops the change itself: a failure is only logged.
 */
export async function beforeChange(pageId: string, videoId: string, token: string): Promise<(image: Blob, note: ChangeNote) => Promise<void>> {
  const failed = (what: string) => (e: unknown) => {
    console.warn(`Thumbnail results: ${what} failed:`, e instanceof Error ? e.message : e);
    return null;
  };
  // A movie that isn't live yet has no views to compare.
  const waiting = await one("SELECT 1 FROM batches WHERE page_id = $1 AND fb_video_id = $2 AND status = 'scheduled'", [pageId, videoId]).catch(failed("looking up the movie"));
  if (waiting) return async () => {};
  const [old] = await Promise.all([
    copyCurrent(videoId, token).catch(failed("copying the old thumbnail")),
    one<{ format: Format }>("SELECT format FROM posts WHERE id = $1 AND page_id = $2", [videoId, pageId])
      .then((p) => (p ? saveNow(pageId, videoId, p.format, token) : undefined))
      .catch(failed("saving the views")),
  ]);
  return async (image, note) => {
    try {
      const id = randomUUID();
      const [before, after] = await Promise.all([
        old && keep(pageId, id, "before", old).catch(failed("keeping the old thumbnail")),
        image.arrayBuffer().then((b) => keep(pageId, id, "after", Buffer.from(b))).catch(failed("keeping the new thumbnail")),
      ]);
      await q(
        "INSERT INTO thumbnail_changes (id, page_id, video_id, kind, artwork_id, before_path, after_path, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [id, pageId, videoId, note.kind, note.artworkId ?? null, before, after, note.userId],
      );
      await settleResults(pageId); // says at once when there is nothing to compare with
    } catch (e) {
      failed("noting the change")(e);
    }
  };
}

async function copyCurrent(videoId: string, token: string): Promise<Buffer | null> {
  if (!storageReady()) return null;
  const { best } = await thumbnailOf(videoId, token);
  if (!best?.startsWith("https://")) return null;
  const res = await fetch(best, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok || Number(res.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) throw new Error(`Facebook answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Keeps a picture in private storage. Null when there is no storage or it isn't a picture. */
async function keep(pageId: string, id: string, side: "before" | "after", bytes: Buffer): Promise<string | null> {
  const mime = imageMime(bytes);
  if (!storageReady() || !mime || bytes.length > MAX_IMAGE_BYTES) return null;
  const key = `thumbnails/${pageId}/${id}-${side}.${mime.split("/")[1]}`;
  await putObject(key, bytes, mime);
  return key;
}

// ---- Working out results --------------------------------------------------------------------------------

async function seriesOf(pageId: string, from: Date, to: Date, videoId?: string): Promise<Map<string, { format: Format; totals: Total[] }>> {
  const rows = await q<{ video_id: string; format: Format; at: Date; views: number }>(
    `SELECT video_id, format, at, views FROM video_views WHERE page_id = $1 AND at BETWEEN $2 AND $3 AND ($4::text IS NULL OR video_id = $4) ORDER BY video_id, at DESC`,
    [pageId, from, to, videoId ?? null],
  );
  const out = new Map<string, { format: Format; totals: Total[] }>();
  for (const r of rows) {
    const s = out.get(r.video_id) ?? { format: r.format, totals: [] }; // newest first: a video now counted as a Reel keeps only its Reel totals
    if (r.format === s.format) s.totals.unshift({ at: r.at.getTime(), views: r.views });
    out.set(r.video_id, s);
  }
  return out;
}

/** Writes the result of every change on the Page that can be told now. Each is written once and then stays. */
export async function settleResults(pageId: string, now = Date.now()) {
  const open = await q<{ id: string; video_id: string; changed_at: Date; published_at: Date | null; previous: Date | null; next: Date | null }>(
    `SELECT * FROM (
       SELECT c.id, c.video_id, c.changed_at, c.outcome, p.published_at,
              lag(c.changed_at) OVER w AS previous, lead(c.changed_at) OVER w AS next
       FROM thumbnail_changes c LEFT JOIN posts p ON p.id = c.video_id WHERE c.page_id = $1
       WINDOW w AS (PARTITION BY c.video_id ORDER BY c.changed_at, c.id)
     ) x WHERE outcome IS NULL`,
    [pageId],
  );
  if (!open.length) return 0;
  const days = (d: number) => d * DAY_MS;
  const first = Math.min(...open.map((c) => c.changed_at.getTime()));
  const series = await seriesOf(pageId, new Date(first - days(WINDOW_DAYS + 4)), new Date(now));
  const published = new Map((await q<{ id: string; published_at: Date }>("SELECT id, published_at FROM posts WHERE page_id = $1", [pageId])).map((p) => [p.id, p.published_at.getTime()]));
  const changes = await q<{ video_id: string; changed_at: Date }>("SELECT video_id, changed_at FROM thumbnail_changes WHERE page_id = $1 AND changed_at >= $2", [pageId, new Date(first - days(WINDOW_DAYS))]);
  let settled = 0;
  for (const c of open) {
    const at = c.changed_at.getTime();
    const { from, to } = windowOf(at, c.previous?.getTime() ?? null, c.next?.getTime() ?? null);
    // A video whose own thumbnail changed in these days says nothing about how views fade.
    const changed = new Set(changes.filter((x) => x.changed_at.getTime() > from && x.changed_at.getTime() < to).map((x) => x.video_id));
    const peers: Peer[] = [...series].filter(([id]) => id !== c.video_id && !changed.has(id) && published.has(id)).map(([id, s]) => ({ publishedAt: published.get(id)!, series: s.totals }));
    const r = measure({
      series: series.get(c.video_id)?.totals ?? [],
      publishedAt: c.published_at?.getTime() ?? Infinity,
      changedAt: at,
      previous: c.previous?.getTime() ?? null,
      next: c.next?.getTime() ?? null,
      peers,
      now,
    });
    if (!r) continue;
    await q("UPDATE thumbnail_changes SET outcome = $2, before_avg = $3, after_avg = $4, expected_avg = $5, after_days = $6 WHERE id = $1 AND outcome IS NULL", [c.id, r.outcome, r.before, r.after, r.expected, r.afterDays]);
    settled++;
  }
  return settled;
}

// ---- Reading them ---------------------------------------------------------------------------------------

export interface ThumbnailChange {
  id: string;
  videoId: string;
  title: string | null;
  format: Format | null;
  permalink: string | null;
  kind: ThumbnailKind;
  changedAt: string;
  hasBefore: boolean;
  hasAfter: boolean;
  /** Null while it is being measured. */
  outcome: Outcome | null;
  /** Against what was expected; set for better, worse and same. */
  percent: number | null;
  before: number | null;
  after: number | null;
  expected: number | null;
  /** Days after the change that count: 7, or fewer when the thumbnail was changed again. */
  days: number;
  cutShort: boolean;
  /** Which of those days it is now, while measuring. */
  day: number | null;
  readyAt: string | null;
  /** The newest change of its video. */
  latest: boolean;
}

const LIST = `
  SELECT c.*, coalesce(nullif(p.title, ''), nullif(split_part(p.caption, E'\\n', 1), ''), (SELECT nullif(b.title, '') FROM batches b WHERE b.fb_video_id = c.video_id AND b.page_id = c.page_id LIMIT 1)) AS title,
         p.format, p.permalink, p.published_at, a.image IS NOT NULL AS has_art,
         lag(c.changed_at) OVER w AS previous, lag(c.kind) OVER w AS previous_kind, lead(c.changed_at) OVER w AS next
  FROM thumbnail_changes c LEFT JOIN posts p ON p.id = c.video_id LEFT JOIN video_artwork a ON a.id = c.artwork_id`;
const WINDOW = "WINDOW w AS (PARTITION BY c.video_id ORDER BY c.changed_at, c.id)";

interface ListRow {
  id: string;
  page_id: string;
  video_id: string;
  title: string | null;
  format: Format | null;
  permalink: string | null;
  published_at: Date | null;
  kind: ThumbnailKind;
  before_path: string | null;
  after_path: string | null;
  has_art: boolean;
  changed_at: Date;
  outcome: Outcome | null;
  before_avg: number | null;
  after_avg: number | null;
  expected_avg: number | null;
  after_days: number | null;
  previous: Date | null;
  previous_kind: ThumbnailKind | null;
  next: Date | null;
}

function shown(r: ListRow, now = Date.now()): ThumbnailChange {
  const at = r.changed_at.getTime();
  const { to } = windowOf(at, null, r.next?.getTime() ?? null);
  const days = Math.max(1, Math.round(r.after_days ?? (to - at) / DAY_MS));
  const compared = r.outcome === "better" || r.outcome === "worse" || r.outcome === "same";
  return {
    id: r.id,
    videoId: r.video_id,
    title: r.title,
    format: r.format,
    permalink: r.permalink,
    kind: r.kind,
    changedAt: r.changed_at.toISOString(),
    hasBefore: !!r.before_path,
    hasAfter: !!r.after_path || r.has_art,
    outcome: r.outcome,
    percent: compared && r.after_avg !== null && r.expected_avg ? percentOf(r.after_avg, r.expected_avg) : null,
    before: r.before_avg,
    after: r.after_avg,
    expected: r.expected_avg,
    days,
    cutShort: to < at + WINDOW_DAYS * DAY_MS,
    day: r.outcome ? null : Math.min(days, Math.floor((now - at) / DAY_MS) + 1),
    readyAt: r.outcome ? null : new Date(to).toISOString(),
    latest: !r.next,
  };
}

export interface KindResult {
  kind: Exclude<ThumbnailKind, "earlier">;
  /** Changes with a result. */
  results: number;
  /** Typical difference from what was expected; null below MIN_RESULTS. */
  percent: number | null;
}
const KINDS = ["artwork", "frame_text", "frame", "upload"] as const;

/** The typical gain of each kind: the geometric mean, so one runaway video doesn't speak for the rest. */
export function byKind(changes: Pick<ThumbnailChange, "kind" | "percent" | "after" | "expected">[]): KindResult[] {
  return KINDS.map((kind) => {
    const ratios = changes.filter((c) => c.kind === kind && c.percent !== null).map((c) => Math.max(0.01, c.after! / c.expected!));
    const typical = Math.exp(ratios.reduce((s, r) => s + Math.log(r), 0) / (ratios.length || 1));
    return { kind, results: ratios.length, percent: ratios.length >= MIN_RESULTS ? percentOf(typical, 1) : null };
  });
}

/** Every change on the Page, newest first, and how each kind does. */
export async function thumbnailResults(pageId: string) {
  const rows = await q<ListRow>(`${LIST} WHERE c.page_id = $1 AND ${pageInWorkspace("$2", "c.page_id")} ${WINDOW} ORDER BY c.changed_at DESC, c.id`, [pageId, currentWorkspace()]);
  const saved = await one<{ at: Date | null }>("SELECT max(at) AS at FROM video_views WHERE page_id = $1", [pageId]);
  const changes = rows.map((r) => shown(r));
  return { changes, kinds: byKind(changes), viewsSavedAt: saved?.at?.toISOString() ?? null };
}

/** The paths and owner of one change, or null when this workspace has no such change. */
async function rowOf(id: string): Promise<ListRow | null> {
  const c = await one<{ page_id: string; video_id: string }>(`SELECT page_id, video_id FROM thumbnail_changes WHERE id = $1 AND ${pageInWorkspace("$2")}`, [id, currentWorkspace()]);
  if (!c) return null;
  const all = await q<ListRow>(`${LIST} WHERE c.page_id = $1 AND c.video_id = $2 ${WINDOW}`, [c.page_id, c.video_id]);
  return all.find((r) => r.id === id) ?? null;
}

export interface ViewsDay {
  /** When the day starts, counted from the moment of the change. */
  from: string;
  views: number | null;
  expected: number | null;
}
export interface EarlierThumbnail {
  id: string;
  /** Null: the one it had before its first change here. */
  kind: ThumbnailKind | null;
  from: string | null;
  to: string;
}

/** One change with the days behind it, and the thumbnails this video had before. */
export async function thumbnailResult(id: string): Promise<{ change: ThumbnailChange; beforeKind: ThumbnailKind | null; days: ViewsDay[]; earlier: EarlierThumbnail[] } | null> {
  const r = await rowOf(id);
  if (!r) return null;
  const at = r.changed_at.getTime();
  const { to } = windowOf(at, null, r.next?.getTime() ?? null);
  const totals = (await seriesOf(r.page_id, new Date(at - (WINDOW_DAYS + 4) * DAY_MS), new Date(to + 4 * DAY_MS), r.video_id)).get(r.video_id)?.totals ?? [];
  const days: ViewsDay[] = [];
  for (let d = -WINDOW_DAYS; d < WINDOW_DAYS; d++) {
    const from = at + d * DAY_MS;
    if (from + DAY_MS > to && d >= 0) break;
    days.push({ from: new Date(from).toISOString(), views: rate(totals, from, from + DAY_MS), expected: d >= 0 ? r.expected_avg : null });
  }
  const earlier = await q<{ id: string; changed_at: Date; previous: Date | null; previous_kind: ThumbnailKind | null; published_at: Date | null; before_path: string | null }>(
    `${LIST} WHERE c.page_id = $1 AND c.video_id = $2 ${WINDOW} ORDER BY c.changed_at DESC`,
    [r.page_id, r.video_id],
  );
  return {
    change: shown(r),
    beforeKind: r.previous_kind,
    days: days.some((d) => d.views !== null) ? days : [],
    earlier: earlier
      .filter((e) => e.before_path)
      .map((e) => ({ id: e.id, kind: e.previous_kind, from: (e.previous ?? e.published_at)?.toISOString() ?? null, to: e.changed_at.toISOString() })),
  };
}

/** The picture before or after a change, or null when none was kept. */
export async function changePicture(id: string, side: "before" | "after"): Promise<{ pageId: string; videoId: string; image: Buffer } | null> {
  const r = await one<{ page_id: string; video_id: string; before_path: string | null; after_path: string | null; art: Buffer | null }>(
    `SELECT c.page_id, c.video_id, c.before_path, c.after_path, CASE WHEN c.after_path IS NULL THEN a.image END AS art
     FROM thumbnail_changes c LEFT JOIN video_artwork a ON a.id = c.artwork_id WHERE c.id = $1 AND ${pageInWorkspace("$2", "c.page_id")}`,
    [id, currentWorkspace()],
  );
  const path = side === "before" ? r?.before_path : r?.after_path;
  const image = path ? Buffer.from(await readBuffer(path)) : side === "after" ? r?.art : null;
  return r && image ? { pageId: r.page_id, videoId: r.video_id, image } : null;
}
