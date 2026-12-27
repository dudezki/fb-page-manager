import { one, q } from "../db.js";
import { GraphError, graphGet } from "./graph.js";

/**
 * What a Page earned from Facebook's Content Monetization (Figma 94). Facebook's figure is an estimate that it keeps
 * correcting for some days, so every sync reads the whole window again and overwrites what was stored.
 *
 * Meta announced the metric with Graph API v23 (May 2025) and documents little of its answer. The first live sync
 * (2026-12-26) showed the daily series and each post's lifetime amount as `{ currency, microAmount }`; amounts are
 * still read tolerantly (`readAmount`), and a refusal is told apart from "not monetized" by Facebook's own words.
 * The split is Facebook's `earning_source` breakdown, whose amounts come as bare numbers in a unit it does not
 * name: they are scaled by what the same days' totals say, and left out when the two cannot be reconciled.
 *
 * The unit: a `microAmount` is a millionth of a CENT, not of a dollar. Read as millionths of a dollar (until
 * 2026-12-27) every figure was 100 times too high: the app showed about $107 for November 2026 where Facebook's own
 * Creator Dashboard showed $1.42 for Content Monetization, and the split's bare numbers, which are dollars, added up
 * to exactly 0.01 of the totals.
 *
 * Content Monetization is one programme of several. `monetization_approximate_earnings` is what Facebook's dashboard
 * calls "Approximate earnings": every programme together (Stars, Subscriptions, Content Monetization), as a bare
 * number a day. It is stored beside the rest as source `ALL` and is the headline wherever a Page has it (Figma 100);
 * Facebook gives the app no split of it, so what is not Content Monetization is shown as one remainder.
 */
export const EARNINGS_METRIC = "content_monetization_earnings";
const ALL_METRIC = "monetization_approximate_earnings";
/** The `source` of a day's amount from every programme together. Not a name Facebook uses for a source. */
export const ALL = "@all";
export type EarningsState = "ok" | "none" | "denied";

const DAYS = 90;
const DAY = 86_400_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Keys under which Facebook may name what an amount came from, when it splits one day into several. */
const SOURCE_KEYS = ["earning_source", "content_type", "monetization_tool"];
const MICRO_KEYS = ["microAmount", "micro_amount", "amount_micros", "microamount"];
const PLAIN_KEYS = ["amount", "value", "total"];
const CURRENCY_KEYS = ["currency", "currency_code"];
/** How many of Facebook's "micro" amounts make one whole unit of the currency: a million to the cent. */
export const MICRO = 1e8;

export interface Amount {
  amount: number;
  currency: string | null;
}

/**
 * One amount out of Facebook's answer: a bare number, or an object holding the number and its currency. Micro
 * amounts ("micro" in the key or the unit) become whole units, see `MICRO`. Null for anything that holds no number.
 */
export function readAmount(value: unknown, unit?: string | null): Amount | null {
  const micro = /micro/i.test(unit ?? "");
  if (typeof value === "number") return Number.isFinite(value) ? { amount: micro ? value / MICRO : value, currency: null } : null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const currencyKey = CURRENCY_KEYS.find((k) => typeof o[k] === "string" && /^[A-Za-z]{3}$/.test(o[k] as string));
  const currency = currencyKey ? (o[currencyKey] as string).toUpperCase() : null;
  const num = (k: string) => (typeof o[k] === "number" ? (o[k] as number) : typeof o[k] === "string" && o[k] !== "" && Number.isFinite(Number(o[k])) ? Number(o[k]) : null);
  for (const k of MICRO_KEYS) {
    const n = num(k);
    if (n !== null) return { amount: n / MICRO, currency };
  }
  for (const k of PLAIN_KEYS) {
    const n = num(k);
    if (n !== null) return { amount: micro || /micro/i.test(String(o.unit ?? "")) ? n / MICRO : n, currency };
  }
  return null;
}

interface Series {
  name?: string;
  period?: string;
  unit?: string;
  values?: ({ value?: unknown; end_time?: string; unit?: string; currency?: string } & Record<string, unknown>)[];
}

export interface EarningRow extends Amount {
  day: string;
  /** `total`, or Facebook's own name for a part of the day's amount. */
  source: string;
}

/**
 * The days in one answer. A day Facebook splits (several values with the same end time, each naming its source) is
 * stored part by part plus their sum as `total`. Facebook stamps a day with the midnight that ends it.
 */
export function readSeries(data: Series[]): EarningRow[] {
  const rows: EarningRow[] = [];
  for (const s of data) {
    for (const v of s.values ?? []) {
      if (!v.end_time || Number.isNaN(Date.parse(v.end_time))) continue;
      const a = readAmount(v.value, v.unit ?? s.unit);
      if (!a) continue;
      const day = ymd(new Date(Date.parse(v.end_time) - DAY));
      const key = SOURCE_KEYS.find((k) => typeof v[k] === "string" && v[k]);
      const currency = a.currency ?? (typeof v.currency === "string" && /^[A-Za-z]{3}$/.test(v.currency) ? v.currency.toUpperCase() : null);
      rows.push({ day, source: key ? String(v[key]).toLowerCase().slice(0, 60) : "total", amount: a.amount, currency });
    }
  }
  const totalDays = new Set(rows.filter((r) => r.source === "total").map((r) => r.day));
  const sums = new Map<string, EarningRow>();
  for (const r of rows) {
    if (r.source === "total" || totalDays.has(r.day)) continue;
    const t = sums.get(r.day) ?? { day: r.day, source: "total", amount: 0, currency: r.currency };
    t.amount += r.amount;
    sums.set(r.day, t);
  }
  return [...rows, ...sums.values()];
}

/** A refusal for want of access to the Page's monetization insights, as opposed to a Page that earns nothing. */
export const isDenied = (e: GraphError) => e.isPermission || /monetization insights|page admins|not authorized|permission/i.test(e.message);

type Problem = (line: string) => void;
const fatal = (e: unknown) => e instanceof GraphError && (e.isTokenProblem || e.isRateLimit);

/**
 * What the parts must be multiplied by to be in the totals' unit: 1 when they already add up to them (what Facebook
 * sends: dollars), or what turns micro amounts into whole units. Null when they are neither (or there is nothing to
 * compare), and then nothing is kept.
 */
export function partsScale(parts: number, total: number): number | null {
  if (!(parts > 0) || !(total > 0)) return null;
  const near = (r: number) => r > 0.9 && r < 1.1;
  if (near(parts / total)) return 1;
  if (near(parts / MICRO / total)) return 1 / MICRO;
  return null;
}

/**
 * Facebook's own split of each day's amount by source, for "Where it came from". It replaces what was stored for the
 * window, so a source Facebook stops naming does not linger. Trouble here is logged and never the sync's: the totals
 * are already in. Logs the sources' names and counts, no amounts.
 */
async function syncSources(pageId: string, token: string, totals: EarningRow[], until: number) {
  const parts: EarningRow[] = [];
  try {
    for (let from = until - DAYS * DAY; from < until; from += 30 * DAY) {
      const to = Math.min(from + 30 * DAY, until);
      const res = await graphGet<{ data?: Series[] }>(`${pageId}/insights`, token, { metric: EARNINGS_METRIC, period: "day", breakdown: "earning_source", since: ymd(new Date(from)), until: ymd(new Date(to)) });
      parts.push(...readSeries(res.data ?? []).filter((r) => r.source !== "total"));
    }
  } catch (e) {
    if (fatal(e) || !(e instanceof GraphError)) throw e;
    console.info(JSON.stringify({ event: "earnings_sources", page: pageId, ok: false, code: e.code, message: e.message.slice(0, 200) }));
    return;
  }
  const total = new Map(totals.map((r) => [r.day, r.amount]));
  const shared = parts.filter((r) => total.has(r.day));
  const days = new Set(shared.map((r) => r.day));
  const partsSum = shared.reduce((n, r) => n + r.amount, 0);
  const totalSum = [...days].reduce((n, d) => n + total.get(d)!, 0);
  const scale = partsScale(partsSum, totalSum);
  const sources = [...new Set(parts.map((r) => r.source))].sort();
  console.info(JSON.stringify({ event: "earnings_sources", page: pageId, ok: true, sources, days: days.size, ratio: totalSum > 0 ? Number((partsSum / totalSum).toPrecision(3)) : null, scale }));
  if (scale === null) return;
  await q("DELETE FROM page_earnings WHERE page_id = $1 AND source NOT IN ('total', $3) AND day >= $2::date", [pageId, ymd(new Date(until - DAYS * DAY)), ALL]);
  await q(
    `INSERT INTO page_earnings (page_id, day, source, amount, currency)
     SELECT $1, d::date, s, sum(a), NULL FROM unnest($2::text[], $3::text[], $4::float8[]) AS t(d, s, a) GROUP BY 1, 2, 3
     ON CONFLICT (page_id, day, source) DO UPDATE SET amount = excluded.amount`,
    [pageId, shared.map((r) => r.day), shared.map((r) => r.source), shared.map((r) => r.amount * scale)],
  );
}

/** How many of the Page's newest posts are asked for their own amount in one sync, and how many at a time. */
const POSTS_ASKED = 200;
const POSTS_AT_ONCE = 4;

/**
 * One post's amount out of its answer. Facebook gives a post's earnings as a lifetime figure and may repeat the
 * metric in more than one entry; the lifetime entries are preferred and the largest taken, never their sum, so a
 * repeated figure is not counted twice. Null when the answer holds no amount.
 */
export function readPostAmount(data: Series[]): Amount | null {
  const ours = data.filter((s) => !s.name || s.name === EARNINGS_METRIC);
  const lifetime = ours.filter((s) => s.period === "lifetime");
  let best: Amount | null = null;
  for (const s of lifetime.length ? lifetime : ours) {
    for (const v of s.values ?? []) {
      const a = readAmount(v.value, v.unit ?? s.unit);
      if (a && (!best || a.amount > best.amount)) best = a;
    }
  }
  return best;
}

/**
 * Each recent post's own earnings, for "Top earners". A post Facebook won't answer for keeps what it had: one
 * post's trouble is not the sync's, so only a token or rate problem stops it. Logs one line of counts, no amounts.
 */
async function syncPostEarnings(pageId: string, token: string) {
  const posts = await q<{ id: string }>(
    "SELECT id FROM posts WHERE page_id = $1 AND published_at >= now() - make_interval(days => $2) ORDER BY published_at DESC LIMIT $3",
    [pageId, DAYS, POSTS_ASKED],
  );
  let read = 0;
  let failed = 0;
  let byOwnId = 0;
  let firstError: string | null = null;
  let next = 0;
  const worker = async () => {
    while (next < posts.length) {
      const id = posts[next++]!.id;
      try {
        let res: { data?: Series[] };
        try {
          res = await graphGet<{ data?: Series[] }>(`${pageId}_${id}/insights`, token, { metric: EARNINGS_METRIC });
        } catch (e) {
          if (fatal(e) || !(e instanceof GraphError)) throw e;
          // Most videos are the post `{page}_{video}`; for the rest Facebook names the post itself.
          const own = (await graphGet<{ post_id?: string }>(id, token, { fields: "post_id" })).post_id;
          if (!own || own === `${pageId}_${id}` || !/^\d+(_\d+)?$/.test(own)) throw e;
          res = await graphGet<{ data?: Series[] }>(`${own}/insights`, token, { metric: EARNINGS_METRIC });
          byOwnId++;
        }
        const a = readPostAmount(res.data ?? []);
        if (!a) continue;
        await q("UPDATE posts SET earnings = $2 WHERE id = $1 AND page_id = $3", [id, a.amount, pageId]);
        read++;
      } catch (e) {
        if (fatal(e) || !(e instanceof GraphError)) throw e;
        failed++;
        firstError ??= `${e.code ?? ""} ${e.message}`.trim().slice(0, 200);
      }
    }
  };
  await Promise.all(Array.from({ length: POSTS_AT_ONCE }, worker));
  console.info(JSON.stringify({ event: "earnings_posts", page: pageId, asked: posts.length, read, byOwnId, failed, firstError }));
}

/**
 * Every programme together, for the same days, stored as source `ALL`. Says whether anything was earned. A refusal
 * is not a sync problem: the Page keeps its Content Monetization figures. The log line carries how the two relate,
 * never an amount.
 */
async function syncAll(pageId: string, token: string, totals: EarningRow[], until: number): Promise<boolean> {
  const all: EarningRow[] = [];
  try {
    for (let from = until - DAYS * DAY; from < until; from += 30 * DAY) {
      const to = Math.min(from + 30 * DAY, until);
      const res = await graphGet<{ data?: Series[] }>(`${pageId}/insights`, token, { metric: ALL_METRIC, period: "day", since: ymd(new Date(from)), until: ymd(new Date(to)) });
      all.push(...readSeries(res.data ?? []).filter((r) => r.source === "total"));
    }
  } catch (e) {
    if (fatal(e) || !(e instanceof GraphError)) throw e;
    console.info(JSON.stringify({ event: "earnings_all", page: pageId, ok: false, code: e.code, message: e.message.slice(0, 200) }));
    return false;
  }
  if (all.length) {
    await q(
      `INSERT INTO page_earnings (page_id, day, source, amount, currency)
       SELECT $1, d::date, $5, a, c FROM unnest($2::text[], $3::float8[], $4::text[]) AS t(d, a, c)
       ON CONFLICT (page_id, day, source) DO UPDATE SET amount = excluded.amount, currency = COALESCE(excluded.currency, page_earnings.currency)`,
      [pageId, all.map((r) => r.day), all.map((r) => r.amount), all.map((r) => r.currency), ALL],
    );
  }
  const mine = new Map(totals.map((r) => [r.day, r.amount]));
  const ratio = (last: number) => {
    const rows = all.filter((r) => mine.has(r.day) && Date.parse(r.day) >= until - (last + 1) * DAY);
    const part = rows.reduce((n, r) => n + mine.get(r.day)!, 0);
    return part > 0 ? Number((rows.reduce((n, r) => n + r.amount, 0) / part).toPrecision(3)) : null;
  };
  console.info(JSON.stringify({ event: "earnings_all", page: pageId, ok: true, days: all.length, ratio90: ratio(DAYS), ratio28: ratio(28) }));
  return all.some((r) => r.amount > 0);
}

/**
 * Reads the last 90 days of the Page's estimated earnings and stores them. Never throws for want of earnings: a Page
 * outside Content Monetization ends as `none`, a refusal as `denied`. A token or rate problem is the caller's to handle.
 */
export async function syncEarnings(pageId: string, token: string, problem: Problem): Promise<EarningsState | null> {
  const until = Date.now();
  const rows: EarningRow[] = [];
  let state: EarningsState | null = null;
  let answered = false;
  try {
    for (let from = until - DAYS * DAY; from < until; from += 30 * DAY) {
      const to = Math.min(from + 30 * DAY, until);
      const res = await graphGet<{ data?: Series[] }>(`${pageId}/insights`, token, { metric: EARNINGS_METRIC, period: "day", since: ymd(new Date(from)), until: ymd(new Date(to)) });
      if (res.data?.length) answered = true;
      rows.push(...readSeries(res.data ?? []));
    }
    // Facebook answers a Page that isn't in the programme with an empty list, not an error.
    state = answered ? "ok" : "none";
  } catch (e) {
    if (fatal(e)) throw e;
    if (!(e instanceof GraphError)) throw e;
    if (isDenied(e)) state = "denied";
    else if (e.code === 100) state = "none";
    else problem(`${EARNINGS_METRIC}: ${e.message}`);
    console.info(JSON.stringify({ event: "earnings_refused", page: pageId, code: e.code, subcode: e.subcode, httpStatus: e.httpStatus, state }));
  }
  if (rows.length) {
    await q(
      `INSERT INTO page_earnings (page_id, day, source, amount, currency)
       SELECT $1, d::date, s, a, c FROM unnest($2::text[], $3::text[], $4::float8[], $5::text[]) AS t(d, s, a, c)
       ON CONFLICT (page_id, day, source) DO UPDATE SET amount = excluded.amount, currency = COALESCE(excluded.currency, page_earnings.currency)`,
      [pageId, rows.map((r) => r.day), rows.map((r) => r.source), rows.map((r) => r.amount), rows.map((r) => r.currency)],
    );
  }
  const totals = rows.filter((r) => r.source === "total");
  // A Page can earn from Stars or Subscriptions without being in Content Monetization.
  if ((state === "ok" || state === "none") && (await syncAll(pageId, token, totals, until)) && state === "none") state = "ok";
  if (state) await q("UPDATE pages SET earnings_state = $2, earnings_synced_at = now() WHERE id = $1", [pageId, state]);
  if (state === "ok" && totals.length) {
    const days = totals.map((r) => r.day).sort();
    console.info(JSON.stringify({ event: "earnings_days", page: pageId, days: days.length, first: days[0] ?? null, last: days.at(-1) ?? null }));
    await syncSources(pageId, token, totals, until);
    await syncPostEarnings(pageId, token);
  }
  return state;
}

/** Of these Pages, the ones with an amount stored: Home's band has a fifth figure for them. */
export async function pagesWithEarnings(pageIds: string[]): Promise<Set<string>> {
  if (!pageIds.length) return new Set();
  const rows = await q<{ id: string }>("SELECT DISTINCT page_id AS id FROM page_earnings WHERE page_id = ANY($1) AND source IN ('total', $2)", [pageIds, ALL]);
  return new Set(rows.map((r) => r.id));
}

export const PERIODS = [7, 28, 90] as const;
export type Period = (typeof PERIODS)[number];

export interface EarningsPost {
  id: string;
  title: string | null;
  format: "reel" | "video";
  views: number | null;
  earnings: number;
  permalink: string | null;
  /** The movie in this app, when the post went out from here. */
  batchId: string | null;
}

export interface Earnings {
  /** How the last try ended; null before the first one. */
  state: EarningsState | null;
  syncedAt: string | null;
  /** The last day Facebook has counted. Every figure here covers the `days` that end on it. */
  through: string | null;
  currency: string | null;
  days: Period;
  /** What `total` counts: every programme Facebook pays the Page from, or Content Monetization alone when that is all it shared. */
  basis: "all" | "content";
  total: { value: number | null; previous: number | null; change: number | null };
  /** The total's two parts, when it counts every programme and they agree: Content Monetization, and the rest. */
  parts: { content: number; other: number; contentChange: number | null; otherChange: number | null } | null;
  /** Each day's amount; `content` is the Content Monetization inside it, when the total counts every programme. */
  series: { day: string; value: number; content: number | null }[];
  /** Facebook's own split of Content Monetization, largest first. Empty when it gave none. */
  sources: { source: string; amount: number }[];
  /** Posts with an amount of their own, largest first. Empty when Facebook gave none. */
  posts: EarningsPost[];
}

/** The figure for Home's band: the 28 days Facebook last counted against the 28 before. Null wherever there is nothing to show. */
export async function earningsFigure(pageId: string) {
  const e = await earnings(pageId, 28, true);
  return { state: e.state, syncedAt: e.syncedAt, through: e.through, currency: e.currency, value: e.total.value, change: e.total.change };
}

export async function earnings(pageId: string, days: Period, figureOnly = false): Promise<Earnings> {
  const page = await one<{ state: EarningsState | null; at: Date | null }>("SELECT earnings_state AS state, earnings_synced_at AS at FROM pages WHERE id = $1", [pageId]);
  // Facebook counts a day's earnings some days late. Every window ends at the last day it has counted, not today, so
  // a period is never short of its newest days and compares like with like.
  const basis: Earnings["basis"] = (await one("SELECT 1 FROM page_earnings WHERE page_id = $1 AND source = $2 LIMIT 1", [pageId, ALL])) ? "all" : "content";
  const main = basis === "all" ? ALL : "total";
  const span = await one<{ last: string | null; first: string | null; currency: string | null }>(
    `SELECT to_char(max(day), 'YYYY-MM-DD') AS last, to_char(min(day), 'YYYY-MM-DD') AS first,
            (SELECT currency FROM page_earnings WHERE page_id = $1 AND currency IS NOT NULL ORDER BY day DESC LIMIT 1) AS currency
     FROM page_earnings WHERE page_id = $1 AND source = $2`,
    [pageId, main],
  );
  const through = span?.last ?? null;
  const sum = async (source: string, fromDaysBefore: number, toDaysBefore: number) =>
    through
      ? ((
          await one<{ total: number | null }>(
            `SELECT sum(amount)::float8 AS total FROM page_earnings
             WHERE page_id = $1 AND source = $5 AND day > $2::date - $3::int AND day <= $2::date - $4::int`,
            [pageId, through, fromDaysBefore, toDaysBefore, source],
          )
        )?.total ?? null)
      : null;
  const [value, previous, content, contentBefore] = await Promise.all([sum(main, days, 0), sum(main, days * 2, days), basis === "all" ? sum("total", days, 0) : null, basis === "all" ? sum("total", days * 2, days) : null]);
  // A change only against a whole earlier period: with less stored than that, the comparison would flatter.
  const wholeBefore = !!through && !!span?.first && Date.parse(span.first) <= Date.parse(through) - (days * 2 - 1) * DAY;
  const change = (now: number | null, before: number | null) => (now !== null && before !== null && before > 0 && wholeBefore ? (now - before) / before : null);
  // The parts only when they agree: Content Monetization can't be more than everything (half a cent of rounding aside).
  const agree = value !== null && content !== null && value - content > -0.005;
  const out: Earnings = {
    state: page?.state ?? null,
    syncedAt: page?.at ? page.at.toISOString() : null,
    through,
    currency: span?.currency ?? null,
    days,
    basis,
    total: { value, previous, change: change(value, previous) },
    parts: agree
      ? { content: content!, other: Math.max(0, value! - content!), contentChange: change(content, contentBefore), otherChange: change(value! - content!, previous !== null && contentBefore !== null ? previous - contentBefore : null) }
      : null,
    series: [],
    sources: [],
    posts: [],
  };
  if (figureOnly) return out;
  const [series, sources, posts] = await Promise.all([
    q<{ day: string; value: number; content: number | null }>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, max(amount) FILTER (WHERE source = $4)::float8 AS value,
              ${out.parts ? "max(amount) FILTER (WHERE source = 'total')::float8" : "NULL::float8"} AS content
       FROM page_earnings WHERE page_id = $1 AND source IN ('total', $4) AND day > $3::date - $2::int AND day <= $3::date
       GROUP BY day HAVING max(amount) FILTER (WHERE source = $4) IS NOT NULL ORDER BY day`,
      [pageId, days, through, main],
    ),
    q<{ source: string; amount: number }>(
      `SELECT source, sum(amount)::float8 AS amount FROM page_earnings
       WHERE page_id = $1 AND source NOT IN ('total', $4) AND day > $3::date - $2::int AND day <= $3::date GROUP BY source HAVING sum(amount) > 0 ORDER BY 2 DESC LIMIT 8`,
      [pageId, days, through, ALL],
    ),
    q<{ id: string; title: string | null; format: "reel" | "video"; views: number | null; earnings: number; permalink: string | null; batch_id: string | null }>(
      `SELECT p.id, p.title, p.format, p.views::float8 AS views, p.earnings::float8 AS earnings, p.permalink,
              (SELECT b.id FROM batches b WHERE b.fb_video_id = p.id AND b.page_id = p.page_id LIMIT 1) AS batch_id
       FROM posts p WHERE p.page_id = $1 AND p.earnings >= 0.005 AND p.published_at >= now() - make_interval(days => $2)
       ORDER BY p.earnings DESC LIMIT 10`,
      [pageId, days],
    ),
  ]);
  out.series = series;
  out.sources = sources;
  out.posts = posts.map((p) => ({ id: p.id, title: p.title, format: p.format, views: p.views, earnings: p.earnings, permalink: p.permalink, batchId: p.batch_id }));
  return out;
}
