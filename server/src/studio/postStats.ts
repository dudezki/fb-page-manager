import { one } from "../db.js";
import { GraphError, graphGet } from "../facebook/graph.js";
import { getPageToken } from "../facebook/pages.js";
import { StudioError } from "./studio.js";

/**
 * Live numbers for a posted photo post, read from Facebook each time the post is opened (photo posts are not
 * synced). Counts come from the post itself; views and unique viewers from post insights. Meta retired the
 * old reach and impressions metrics in 2026: `post_total_media_view_unique` is its named replacement for
 * reach, so each insight is asked for on its own and one Meta drops comes back as null, not as a failure.
 */
export interface PostStats {
  /** Facebook no longer has the post (deleted or taken down). */
  gone: boolean;
  reactions: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
  viewers: number | null;
  checkedAt: string;
}

interface Counts {
  reactions?: { summary?: { total_count?: number } };
  comments?: { summary?: { total_count?: number } };
  shares?: { count?: number };
}
interface Insights {
  data: { name: string; values: { value: unknown }[] }[];
}

const COUNT_FIELDS = "reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares";

export async function postInsight(postId: string, token: string, metric: string): Promise<number | null> {
  try {
    const r = await graphGet<Insights>(`${postId}/insights`, token, { metric, period: "lifetime" });
    const v = r.data.find((d) => d.name === metric)?.values[0]?.value;
    return typeof v === "number" ? v : null;
  } catch (e) {
    if (e instanceof GraphError && (e.isTokenProblem || e.isRateLimit)) throw e;
    return null; // retired, not available for this post, or no read_insights
  }
}

export async function photoPostStats(id: string): Promise<PostStats> {
  const row = await one<{ page_id: string; fb_post_id: string | null }>(
    "SELECT page_id, fb_post_id FROM photo_posts WHERE id = $1 AND status = 'posted'",
    [id],
  );
  if (!row?.fb_post_id || row.fb_post_id === "pending") throw new StudioError("This post isn't on Facebook yet.", 409);
  const token = await getPageToken(row.page_id);
  if (!token) throw new StudioError("This Page has no token. Connect it in Settings to see the numbers.", 409);
  const checkedAt = new Date().toISOString();
  const postId = row.fb_post_id;

  let counts: Counts;
  try {
    counts = await graphGet<Counts>(postId, token, { fields: COUNT_FIELDS });
  } catch (e) {
    if (e instanceof GraphError && e.isMissing) {
      return { gone: true, reactions: null, comments: null, shares: null, views: null, viewers: null, checkedAt };
    }
    throw new StudioError(e instanceof GraphError ? e.friendly : "Facebook didn't answer. Try again later.", 502);
  }
  try {
    const [views, viewers] = await Promise.all([postInsight(postId, token, "post_media_view"), postInsight(postId, token, "post_total_media_view_unique")]);
    return {
      gone: false,
      reactions: counts.reactions?.summary?.total_count ?? null,
      comments: counts.comments?.summary?.total_count ?? null,
      shares: counts.shares?.count ?? 0, // Facebook leaves `shares` out when there are none
      views,
      viewers,
      checkedAt,
    };
  } catch (e) {
    throw new StudioError(e instanceof GraphError ? e.friendly : "Facebook didn't answer. Try again later.", 502);
  }
}
