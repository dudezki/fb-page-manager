import { request, type PhotoPost } from "../api";

/** A movie or photo post on the calendar, at the time it went out or will. */
export interface CalendarItem {
  id: string;
  kind: "movie" | "photo";
  title: string;
  at: string;
  state: "scheduled" | "sending" | "posted" | "failed";
  thumb: string | null;
  /** The start of the caption, for the hover card. */
  caption: string;
  /** The pictures the hover card shows: up to five of a post with several photos. */
  images: string[];
  /** How many photos the post holds; 0 for a movie. */
  photos: number;
  permalink: string | null;
}

export const calendarApi = {
  /** `best`: the best open time on each day that can still be scheduled (super admin only). */
  items: (pageId: string, from: Date, to: Date, signal?: AbortSignal) =>
    request<{ items: CalendarItem[]; best: string[] }>(
      "GET",
      `/api/pages/${encodeURIComponent(pageId)}/calendar?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })}`,
      undefined,
      signal,
    ),
  move: (id: string, scheduledFor: string) => request<{ post: PhotoPost }>("POST", `/api/photo-posts/${encodeURIComponent(id)}/reschedule`, { scheduledFor }),
};
