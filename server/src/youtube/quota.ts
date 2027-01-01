import { q, tx } from "../db.js";
import { currentWorkspace } from "../workspace.js";

/**
 * Google lets the whole app start 100 uploads a day, counted from midnight Pacific time. Each workspace gets a share, so
 * one busy subscriber can't use them all. An upload that doesn't fit waits for the next day. One from an AI app that may
 * go past the share (`uncapped`) is counted apart from it, and still against the 100.
 */
export const APP_UPLOADS_PER_DAY = 100;
export const WORKSPACE_UPLOADS_PER_DAY = 10;
const PACIFIC_DAY = "(now() AT TIME ZONE 'America/Los_Angeles')::date";
/** A little after Google's reset, as the two clocks may differ. */
export const NEXT_DAY = `((${PACIFIC_DAY} + 1)::timestamp AT TIME ZONE 'America/Los_Angeles' + interval '5 minutes')`;

/** Takes one of today's uploads for the open workspace, or says whose share is used up. */
export function takeUpload(uncapped = false): Promise<"ok" | "app" | "workspace"> {
  return tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(727003)"); // two uploads starting at once must not both take the last one
    const { rows } = await c.query<{ app: number; own: number }>(
      `SELECT COALESCE(sum(uploads), 0)::int AS app, COALESCE(sum(uploads - uncapped) FILTER (WHERE workspace_id = $1), 0)::int AS own FROM youtube_daily_use WHERE day = ${PACIFIC_DAY}`,
      [currentWorkspace()],
    );
    if (!uncapped && rows[0]!.own >= WORKSPACE_UPLOADS_PER_DAY) return "workspace";
    if (rows[0]!.app >= APP_UPLOADS_PER_DAY) return "app";
    await c.query(`INSERT INTO youtube_daily_use (day, workspace_id, uploads, uncapped) VALUES (${PACIFIC_DAY}, $1, 1, $2) ON CONFLICT (day, workspace_id) DO UPDATE SET uploads = youtube_daily_use.uploads + 1, uncapped = youtube_daily_use.uncapped + $2`, [currentWorkspace(), Number(uncapped)]);
    return "ok";
  });
}

export const returnUpload = (uncapped = false) => q(`UPDATE youtube_daily_use SET uploads = uploads - 1, uncapped = GREATEST(0, uncapped - $2) WHERE day = ${PACIFIC_DAY} AND workspace_id = $1 AND uploads > 0`, [currentWorkspace(), Number(uncapped)]);
