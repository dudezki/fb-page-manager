/**
 * Did the new thumbnail help? Compares a video's views a day before and after the change with what this Page's other
 * videos of a similar age did over the same days, because views fade anyway. An estimate: Facebook gives apps no
 * numbers per thumbnail.
 */
export const DAY_MS = 86_400_000;
export const WINDOW_DAYS = 7;
/** Smaller gaps than this are "No clear change". */
export const CLEAR_PERCENT = 15;
/** Below this many views a day, a few people more or less would decide the result. */
export const MIN_VIEWS_A_DAY = 20;
export const MIN_PEERS = 3;
/** Another video needs a few views a day for its fade to mean anything. */
const MIN_PEER_VIEWS_A_DAY = 5;
/** A total between two saved ones is estimated only when they are this close together (a night or two missed). */
const MAX_GAP_MS = 3 * DAY_MS;

/** One saved running total, oldest first in a series. */
export interface Total {
  at: number;
  views: number;
}
export type Outcome = "better" | "worse" | "same" | "few_views" | "no_before" | "no_peers" | "too_short" | "no_views";
export interface Measured {
  outcome: Outcome;
  before: number | null;
  after: number | null;
  expected: number | null;
  afterDays: number | null;
}
export interface Peer {
  publishedAt: number;
  series: Total[];
}

/** The running total at a moment, or null when no saved totals surround it closely enough. */
export function totalAt(series: Total[], t: number): number | null {
  const i = series.findIndex((s) => s.at >= t);
  if (i < 0) return null;
  const b = series[i]!;
  if (b.at === t) return b.views;
  const a = series[i - 1];
  if (!a || b.at - a.at > MAX_GAP_MS) return null;
  return a.views + ((b.views - a.views) * (t - a.at)) / (b.at - a.at);
}

/** Views a day between two moments. Facebook sometimes corrects a total down; that counts as no views. */
export function rate(series: Total[], from: number, to: number): number | null {
  const [a, b] = [totalAt(series, from), totalAt(series, to)];
  return a === null || b === null || to <= from ? null : Math.max(0, b - a) / ((to - from) / DAY_MS);
}

/** Where the days before and after a change start and end. Another change cuts them short. */
export function windowOf(changedAt: number, previous: number | null, next: number | null) {
  return {
    from: Math.max(changedAt - WINDOW_DAYS * DAY_MS, previous ?? -Infinity),
    to: Math.min(changedAt + WINDOW_DAYS * DAY_MS, next ?? Infinity),
  };
}

const similarAge = (a: number, b: number) => Math.abs(a - b) <= WINDOW_DAYS * DAY_MS || (a >= b / 2 && a <= b * 2);
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** How much of their earlier views similar videos kept over the same days (0.83: faded 17%), or null with too few to say. */
export function fadeOf(peers: Peer[], publishedAt: number, from: number, at: number, to: number): number | null {
  const kept: number[] = [];
  for (const p of peers) {
    if (p.publishedAt > from || !similarAge(at - p.publishedAt, at - publishedAt)) continue;
    const before = rate(p.series, from, at);
    const after = rate(p.series, at, to);
    if (before !== null && after !== null && before >= MIN_PEER_VIEWS_A_DAY) kept.push(after / before);
  }
  return kept.length >= MIN_PEERS ? median(kept) : null;
}

export const percentOf = (after: number, expected: number) => Math.round((after / expected - 1) * 100);

/** The result of one change, or null while it is too early to say. */
export function measure(o: { series: Total[]; publishedAt: number; changedAt: number; previous: number | null; next: number | null; peers: Peer[]; now: number }): Measured | null {
  const { series, changedAt, now } = o;
  const { from, to } = windowOf(changedAt, o.previous, o.next);
  const none = (outcome: Outcome, more: Partial<Measured> = {}): Measured => ({ outcome, before: null, after: null, expected: null, afterDays: null, ...more });

  if (changedAt - from < DAY_MS || o.publishedAt > from || totalAt(series, from) === null) return none("no_before");
  const before = rate(series, from, changedAt);
  // No total since the change yet: tonight's sync brings it, unless Facebook stopped giving this video's views.
  if (before === null) return now - changedAt > MAX_GAP_MS ? none("no_before") : null;
  if (to - changedAt < DAY_MS) return none("too_short", { before });
  const after = rate(series, changedAt, to);
  if (after === null) return now - to > MAX_GAP_MS ? none("no_views", { before }) : null;

  const known = { before, after, afterDays: (to - changedAt) / DAY_MS };
  if (before < MIN_VIEWS_A_DAY) return none("few_views", known);
  const fade = fadeOf(o.peers, o.publishedAt, from, changedAt, to);
  if (fade === null) return none("no_peers", known);
  const expected = before * fade;
  if (expected < 1) return none("few_views", { ...known, expected });
  const percent = percentOf(after, expected);
  return { ...known, expected, outcome: percent >= CLEAR_PERCENT ? "better" : percent <= -CLEAR_PERCENT ? "worse" : "same" };
}
