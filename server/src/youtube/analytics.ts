import { one, q } from "../db.js";
import { youtubeOpen } from "./access.js";
import { accessFor, getTwin } from "./channels.js";
import { channelDays, channelWithTotals, GoogleError, YouTubeError, type ChannelDay } from "./google.js";

/**
 * The channel's numbers for Home's YouTube band (Figma 89 E), for the super admin. Subscribers and all-time views
 * come with the access every channel gave; the 28 days (views, watch time, average view, the daily chart) need the
 * analytics permission. YouTube counts a day two or three days late, so "the last 28 days" end at the newest day it
 * has counted. What it said is kept with the channel for an hour.
 */

const KEEP_MINUTES = 60;
const DAYS = 28;

/** A figure with how it moved against the 28 days before, in percent; null when there is nothing to compare with. */
export interface Moved {
  value: number;
  change: number | null;
}
export interface ChannelNumbers {
  /** Null when the Page has no channel, or YouTube is off for the workspace. */
  channel: { title: string } | null;
  reconnect: boolean;
  /** Null when the channel hides it. */
  subscribers: number | null;
  /** Every view the channel ever had. */
  totalViews: number;
  /** Null without the analytics permission, or before YouTube has counted a day. */
  last28: {
    /** Subscribers gained less those lost. */
    subscribers: number;
    views: Moved;
    watchMinutes: Moved;
    /** Seconds watched per view; null without views. */
    averageViewSec: number | null;
    /** The 28 days, oldest first; a day YouTube left out counts as none. */
    series: { day: string; value: number }[];
  } | null;
  /** The analytics permission is missing and a reconnect would give it. */
  canReconnect: boolean;
  /** YouTube gave the totals but refused the 28 days it was asked for, and none are kept (Figma 97). */
  daysFailed: boolean;
  /** When YouTube was asked. */
  asOf: string | null;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const back = (day: string, n: number) => iso(new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000));
const moved = (now: number, before: number): Moved => ({ value: now, change: before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null });

/** The 28 days ending at the newest counted day, against the 28 before. Exported for the tests. */
export function last28(days: ChannelDay[]): ChannelNumbers["last28"] {
  const newest = days.reduce<string | null>((a, d) => (!a || d.day > a ? d.day : a), null);
  if (!newest) return null;
  const by = new Map(days.map((d) => [d.day, d]));
  const span = (from: number) => Array.from({ length: DAYS }, (_, i) => back(newest, from + DAYS - 1 - i)).map((day) => by.get(day) ?? { day, views: 0, minutesWatched: 0, gained: 0, lost: 0 });
  const [now, before] = [span(0), span(DAYS)];
  const sum = (ds: ChannelDay[], f: (d: ChannelDay) => number) => ds.reduce((a, d) => a + f(d), 0);
  const views = sum(now, (d) => d.views);
  const minutes = sum(now, (d) => d.minutesWatched);
  return {
    subscribers: sum(now, (d) => d.gained - d.lost),
    views: moved(views, sum(before, (d) => d.views)),
    watchMinutes: moved(minutes, sum(before, (d) => d.minutesWatched)),
    averageViewSec: views > 0 ? Math.round((minutes * 60) / views) : null,
    series: now.map((d) => ({ day: d.day, value: d.views })),
  };
}

type Kept = Pick<ChannelNumbers, "subscribers" | "totalViews" | "last28"> & { analytics: boolean };

export async function channelNumbers(pageId: string): Promise<ChannelNumbers> {
  const none: ChannelNumbers = { channel: null, reconnect: false, subscribers: null, totalViews: 0, last28: null, canReconnect: false, daysFailed: false, asOf: null };
  if (!youtubeOpen()) return none;
  const twin = await getTwin(pageId);
  if (!twin) return none;
  const base = { channel: { title: twin.title }, daysFailed: false, canReconnect: !twin.access.analytics && twin.canGiveMore && !twin.needsReconnect };
  if (twin.needsReconnect) return { ...none, ...base, reconnect: true };

  const kept = await one<{ numbers: Kept | null; numbers_at: Date | null; fresh: boolean }>(`SELECT numbers, numbers_at, numbers_at > now() - interval '${KEEP_MINUTES} minutes' AS fresh FROM youtube_channels WHERE id = $1`, [twin.ref]);
  // Kept from before the channel gave the analytics permission: ask again, so the 28 days show at once after a reconnect.
  if (kept?.numbers && kept.fresh && kept.numbers.analytics === twin.access.analytics) return { ...base, reconnect: false, subscribers: kept.numbers.subscribers, totalViews: kept.numbers.totalViews, last28: kept.numbers.last28, asOf: kept.numbers_at!.toISOString() };

  try {
    const access = await accessFor(twin.ref);
    const today = iso(new Date());
    // Asked separately: the totals and the days come from two APIs, each with its own switch and quota, so one refusing must not discard the other.
    const asked = twin.access.analytics
      ? channelDays(access, twin.id, back(today, DAYS * 2 + 3), today).catch((e: unknown) => {
          if (!(e instanceof GoogleError) || e.lostAccess) throw e;
          return e;
        })
      : null;
    const [totals, days] = await Promise.all([channelWithTotals(access), asked]);
    if (!totals || totals.id !== twin.id) return { ...none, ...base, reconnect: true };
    if (days instanceof GoogleError) {
      console.warn(JSON.stringify({ event: "youtube_days_failed", status: days.status, reason: days.reason }));
      // Days read earlier are better than none; without them the totals show, and nothing is kept so the next look asks again.
      if (kept?.numbers?.last28) return { ...base, reconnect: false, subscribers: totals.subscribers, totalViews: totals.views, last28: kept.numbers.last28, asOf: kept.numbers_at!.toISOString() };
      return { ...base, reconnect: false, subscribers: totals.subscribers, totalViews: totals.views, last28: null, daysFailed: true, asOf: new Date().toISOString() };
    }
    const now: Kept = { subscribers: totals.subscribers, totalViews: totals.views, last28: days ? last28(days) : null, analytics: twin.access.analytics };
    await q("UPDATE youtube_channels SET numbers = $2, numbers_at = now() WHERE id = $1", [twin.ref, JSON.stringify(now)]);
    return { ...base, reconnect: false, subscribers: now.subscribers, totalViews: now.totalViews, last28: now.last28, asOf: new Date().toISOString() };
  } catch (e) {
    if (!(e instanceof GoogleError)) throw e;
    if (e.lostAccess) return { ...none, ...base, reconnect: true };
    // YouTube is unreachable or out of quota: the last numbers, however old, are better than none.
    if (kept?.numbers) return { ...base, reconnect: false, subscribers: kept.numbers.subscribers, totalViews: kept.numbers.totalViews, last28: kept.numbers.last28, asOf: kept.numbers_at!.toISOString() };
    console.warn(JSON.stringify({ event: "youtube_numbers_failed", status: e.status, reason: e.reason }));
    throw new YouTubeError(e.outOfQuota ? "YouTube’s daily limit for this app is used up. Try again tomorrow." : "Couldn’t reach YouTube. Try again.", e.outOfQuota ? 503 : 502);
  }
}
