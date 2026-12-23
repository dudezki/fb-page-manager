import { q } from "../db.js";
import { currentWorkspace, pageInWorkspace } from "../workspace.js";
import { shapeContributors, type ContributorRow, type ContributorStat } from "./contributorShape.js";

export const CONTRIBUTOR_WINDOW_DAYS = 28;

/**
 * Where each person's uploads stand across every Page of the workspace, and the views their published movies earned.
 * Covers movies uploaded in the last 28 days. Lists the super admin and every active contributor, plus
 * anyone else who uploaded in that time. Super admin only: the caller must check the role.
 *
 * "scheduled" includes movies being sent to Facebook; "waiting" is everything not yet posted or scheduled.
 * "spend_usd" is what their AI artwork cost in the same window (the only AI use priced per call). Deleted drafts
 * still count, because deleting keeps the row; artwork of a deleted movie or Page does not.
 */
export async function contributorStats(): Promise<ContributorStat[]> {
  const rows = await q<ContributorRow>(
    `SELECT u.id, COALESCE(NULLIF(u.name, ''), u.email) AS name, m.role,
            (count(b.id) FILTER (WHERE b.status = 'published'))::int AS published,
            (count(b.id) FILTER (WHERE b.status IN ('scheduled','uploading')))::int AS scheduled,
            (count(b.id) FILTER (WHERE b.status IN ('new','in_progress')))::int AS waiting,
            (count(b.id) FILTER (WHERE b.status = 'failed'))::int AS failed,
            (count(b.id) FILTER (WHERE b.status = 'removed'))::int AS removed,
            sum(p.views) AS views,
            (count(p.views))::int AS movies_with_views,
            (SELECT sum(a.cost_usd) FROM video_artwork a
              WHERE a.created_by = u.id AND a.created_at >= now() - make_interval(days => $1) AND ${pageInWorkspace("$2", "a.page_id")}) AS spend_usd
     FROM workspace_members m JOIN users u ON u.id = m.user_id
     LEFT JOIN batches b ON b.uploaded_by = u.id AND b.workspace_id = m.workspace_id AND b.created_at >= now() - make_interval(days => $1)
     LEFT JOIN posts p ON p.id = b.fb_video_id AND p.page_id = b.page_id AND b.status = 'published'
     WHERE m.workspace_id = $2
     GROUP BY u.id, m.role, m.status
     HAVING count(b.id) > 0 OR m.status = 'active' OR m.role = 'owner'`,
    [CONTRIBUTOR_WINDOW_DAYS, currentWorkspace()],
  );
  return shapeContributors(rows);
}
