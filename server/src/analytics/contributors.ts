import { q } from "../db.js";
import { shapeContributors, type ContributorRow, type ContributorStat } from "./contributorShape.js";

export const CONTRIBUTOR_WINDOW_DAYS = 28;

/**
 * Where each contributor's uploads for this Page stand, and the views their published movies earned.
 * Covers movies uploaded in the last 28 days. Lists contributors who uploaded in that time, plus active
 * ones assigned to the Page who have not. Super admin only: the caller must check the role.
 *
 * "scheduled" includes movies being sent to Facebook; "waiting" is everything not yet posted or scheduled.
 */
export async function contributorStats(pageId: string): Promise<ContributorStat[]> {
  const rows = await q<ContributorRow>(
    `SELECT u.id, COALESCE(NULLIF(u.name, ''), u.email) AS name,
            (count(b.id) FILTER (WHERE b.status = 'published'))::int AS published,
            (count(b.id) FILTER (WHERE b.status IN ('scheduled','uploading')))::int AS scheduled,
            (count(b.id) FILTER (WHERE b.status IN ('new','in_progress')))::int AS waiting,
            (count(b.id) FILTER (WHERE b.status = 'failed'))::int AS failed,
            (count(b.id) FILTER (WHERE b.status = 'removed'))::int AS removed,
            sum(p.views) AS views,
            (count(p.views))::int AS movies_with_views
     FROM users u
     LEFT JOIN batches b ON b.uploaded_by = u.id AND b.page_id = $1 AND b.created_at >= now() - make_interval(days => $2)
     LEFT JOIN posts p ON p.id = b.fb_video_id AND p.page_id = $1 AND b.status = 'published'
     WHERE u.role = 'contributor'
     GROUP BY u.id
     HAVING count(b.id) > 0
         OR (u.status = 'active' AND EXISTS (SELECT 1 FROM user_pages up WHERE up.user_id = u.id AND up.page_id = $1))`,
    [pageId, CONTRIBUTOR_WINDOW_DAYS],
  );
  return shapeContributors(rows);
}
