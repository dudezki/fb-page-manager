import type { Batch, PhotoPost, PhotoPostListItem } from "../api";

/** The Content page's tabs, and its type filter. */
export type ContentStatus = "todo" | "scheduled" | "published";
export type ContentType = "all" | "movies" | "photos";
export type { PhotoPostListItem };

const BATCH_STATUSES: Record<ContentStatus, readonly Batch["status"][]> = {
  todo: ["new", "in_progress", "failed"],
  scheduled: ["scheduled", "uploading"],
  published: ["published", "removed"],
};
/** A photo post's own status for each tab. */
export const POST_STATUS: Record<ContentStatus, PhotoPost["status"]> = { todo: "draft", scheduled: "scheduled", published: "posted" };

/** Whether a movie belongs on a tab. */
export const batchIn = (s: ContentStatus) => (b: Batch) => BATCH_STATUSES[s].includes(b.status);
/** Whether a photo post belongs on a tab. */
export const postIn = (s: ContentStatus) => (p: PhotoPost) => p.status === POST_STATUS[s];
