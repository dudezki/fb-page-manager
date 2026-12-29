import { api, request, type PhotoPost } from "../api";
import { instagramApi, type PlannedVideo } from "./instagramApi";

/** A movie, a photo post, or a video with a time of its own on Instagram, at the time it went out or will. */
export interface CalendarItem {
  id: string;
  kind: "movie" | "photo" | "instagram";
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
  /** For a movie: its video on Facebook, and whether this app still has the file. */
  movie?: { videoId: string | null; stored: boolean };
  /** For `instagram`: the video that goes there. */
  video?: PlannedVideo;
}

export const calendarApi = {
  /** Where its video plays from, or null when it can't. Facebook's link is the super admin's alone; others get the file this app still has. */
  play: async (pageId: string, i: CalendarItem, owner: boolean, signal: AbortSignal): Promise<string | null> => {
    const onPage = owner ? (i.video?.videoId ?? i.movie?.videoId) : null;
    // A Reel for Instagram alone has no video on Facebook; while it waits, its movie's file is the one that goes.
    const movie = i.movie?.stored ? i.id : i.video && !i.video.videoId && i.state === "scheduled" ? i.video.batchId : null;
    const file = movie && `/api/batches/${encodeURIComponent(movie)}/video`;
    if (!onPage) return file;
    try {
      return (await api.videoPlay(pageId, onPage, signal)).url;
    } catch (e) {
      if (file && !signal.aborted) return file; // one still waiting for its time may have no link yet
      throw e;
    }
  },
  /** `best`: the best open time on each day that can still be scheduled (super admin only). */
  items: (pageId: string, from: Date, to: Date, signal?: AbortSignal) =>
    request<{ items: CalendarItem[]; best: string[] }>(
      "GET",
      `/api/pages/${encodeURIComponent(pageId)}/calendar?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })}`,
      undefined,
      signal,
    ),
  /** Gives it another time, and answers with the time it now has. */
  move: async (pageId: string, i: CalendarItem, to: string): Promise<string> =>
    i.video
      ? ((await (i.video.videoId ? instagramApi.change({ pageId, videoId: i.video.videoId }, { publishAt: to }) : instagramApi.changeMovie(i.video.batchId!, { publishAt: to }))).copy?.publishAt ?? to)
      : ((await request<{ post: PhotoPost }>("POST", `/api/photo-posts/${encodeURIComponent(i.id)}/reschedule`, { scheduledFor: to })).post.scheduledFor ?? to),
};
