import { z } from "zod";
import { one, q } from "../db.js";
import { getPageSettings, timezoneFor } from "../pageSettings.js";
import { forUser } from "../spend/context.js";
import { inPageWorkspace } from "../workspace.js";
import { getCharacter, StudioError } from "../studio/studio.js";
import { IDEA_LIMITS, PLAN_DAYS } from "./ideas.js";
import { isDue, weekAfter } from "./schedule.js";
import { draftWeek, hasFacts } from "./weekPlan.js";

/**
 * Post automation (Figma 64): Plan a week, once a week by itself. It writes ideas and captions as drafts. Making the
 * photos and scheduling the posts stay with a person, so nothing here reaches Facebook. The five-minute job runs it.
 */

export const PostAutomationSettings = z
  .object({
    enabled: z.boolean(),
    weekday: z.number().int().min(0).max(6),
    hour: z.number().int().min(0).max(23),
    /** Photo posts the week should have; ones already planned or scheduled count. */
    posts: z.number().int().min(1).max(PLAN_DAYS),
    characterId: z.uuid().nullable(),
    steer: z.string().trim().max(IDEA_LIMITS.steer),
  })
  .strict();
export type PostAutomationSettings = z.infer<typeof PostAutomationSettings>;

const DEFAULTS: PostAutomationSettings = { enabled: false, weekday: 0, hour: 18, posts: 5, characterId: null, steer: "" };
/** Longer than a function may run, so a run that died doesn't hold the next one back for ever. */
const STUCK = "interval '6 minutes'";
const STOPPED_HALFWAY = "it took too long";

interface Row extends Record<string, unknown> {
  page_id: string;
  enabled: boolean;
  weekday: number;
  hour: number;
  posts: number;
  character_id: string | null;
  steer: string;
  armed_at: Date;
  paused_at: Date | null;
  paused_by_name: string | null;
  running: boolean;
  stuck: boolean;
  last_run_at: Date | null;
  problem: string | null;
  updated_by: string | null;
}
const SELECT = `SELECT a.*, COALESCE(NULLIF(u.name, ''), u.email) AS paused_by_name,
    COALESCE(a.running_since > now() - ${STUCK}, false) AS running, COALESCE(a.running_since <= now() - ${STUCK}, false) AS stuck
  FROM post_automations a LEFT JOIN users u ON u.id = a.paused_by`;

const settingsOf = (r: Row): PostAutomationSettings => ({ enabled: r.enabled, weekday: r.weekday, hour: r.hour, posts: r.posts, characterId: r.character_id, steer: r.steer });

/** One Page's line in the list. */
function lineOf(r: Row | undefined) {
  const s = r ? settingsOf(r) : DEFAULTS;
  return {
    enabled: s.enabled,
    weekday: s.weekday,
    hour: s.hour,
    paused: r?.paused_at ? { at: r.paused_at.toISOString(), by: r.paused_by_name, reason: null } : null,
    running: !!r?.running,
    /** Why it can't plan, or why its last run didn't. */
    problem: s.enabled && !s.characterId ? "choose a character" : r?.stuck ? STOPPED_HALFWAY : (r?.problem ?? null),
    lastRunAt: r?.last_run_at?.toISOString() ?? null,
  };
}

/** Every Page's line, with the drafts still waiting for a person and what the ideas cost since `monthFrom`. */
export async function postOverview(pageIds: string[], monthFrom: Date) {
  const [rows, counts] = await Promise.all([
    q<Row>(`${SELECT} WHERE a.page_id = ANY($1::text[])`, [pageIds]),
    q<{ page_id: string; waiting: number; month: number | null }>(
      `SELECT d.id AS page_id,
         (SELECT count(*)::int FROM photo_posts p JOIN week_plans w ON w.id = p.plan_id
          WHERE p.page_id = d.id AND w.automatic AND p.status = 'draft' AND p.planned_for > now()) AS waiting,
         (SELECT sum(s.cost_usd)::float8 FROM ai_spend s JOIN week_plans w ON w.id = s.plan_id
          WHERE w.page_id = d.id AND w.automatic AND s.what = 'Week ideas' AND s.created_at >= $2) AS month
       FROM unnest($1::text[]) AS d(id)`,
      [pageIds, monthFrom],
    ),
  ]);
  return Object.fromEntries(
    counts.map((c) => [c.page_id, { ...lineOf(rows.find((r) => r.page_id === c.page_id)), waiting: c.waiting, monthCostUsd: c.month }]),
  );
}

/** What the drawer shows for one Page. */
export async function getPostAutomation(pageId: string) {
  const [r, settings, timezone, open, cost] = await Promise.all([
    one<Row>(`${SELECT} WHERE a.page_id = $1`, [pageId]),
    getPageSettings(pageId),
    timezoneFor(pageId),
    one<{ id: string; n: number }>(
      `SELECT w.id, count(*)::int AS n FROM week_plans w JOIN photo_posts p ON p.plan_id = w.id
       WHERE w.page_id = $1 AND w.automatic AND p.status = 'draft' AND p.planned_for > now()
       GROUP BY w.id ORDER BY w.created_at DESC LIMIT 1`,
      [pageId],
    ),
    one<{ cost: number | null }>(
      `SELECT avg(cost_usd)::float8 AS cost FROM (
         SELECT cost_usd FROM ai_spend WHERE what = 'Week ideas' AND page_id = $1 AND cost_usd IS NOT NULL ORDER BY created_at DESC LIMIT 5) x`,
      [pageId],
    ),
  ]);
  return {
    ...lineOf(r ?? undefined),
    settings: r ? settingsOf(r) : DEFAULTS,
    timezone,
    hasFacts: hasFacts(settings),
    /** The newest automatic plan with drafts to look at. */
    open: open ? { planId: open.id, drafts: open.n } : null,
    ideasCostUsd: cost?.cost ?? null,
  };
}

async function check(pageId: string, characterId: string | null) {
  const c = characterId ? await getCharacter(characterId) : null;
  if (!c || c.pageId !== pageId) throw new StudioError("Choose a character on this Page first.", 409);
  if (!hasFacts(await getPageSettings(pageId))) throw new StudioError("Add a few facts about the Page first, so the ideas fit it.", 409);
}

/** Switching it on or moving its time starts the clock again, so an hour that already passed isn't made up for. */
export async function savePostAutomation(pageId: string, s: PostAutomationSettings, userId: string) {
  if (s.enabled) await check(pageId, s.characterId);
  else if (s.characterId && (await getCharacter(s.characterId))?.pageId !== pageId) throw new StudioError("Character not found on this Page.", 404);
  await q(
    `INSERT INTO post_automations AS a (page_id, enabled, weekday, hour, posts, character_id, steer, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (page_id) DO UPDATE SET enabled = EXCLUDED.enabled, weekday = EXCLUDED.weekday, hour = EXCLUDED.hour, posts = EXCLUDED.posts,
       character_id = EXCLUDED.character_id, steer = EXCLUDED.steer, updated_by = EXCLUDED.updated_by, problem = NULL,
       paused_at = CASE WHEN EXCLUDED.enabled AND a.enabled THEN a.paused_at END, paused_by = CASE WHEN EXCLUDED.enabled AND a.enabled THEN a.paused_by END,
       armed_at = CASE WHEN (a.enabled, a.weekday, a.hour) IS DISTINCT FROM (EXCLUDED.enabled, EXCLUDED.weekday, EXCLUDED.hour) THEN now() ELSE a.armed_at END`,
    [pageId, s.enabled, s.weekday, s.hour, s.posts, s.characterId, s.steer, userId],
  );
}

/** Pauses it on this Page, or on every Page (null). Returns the Pages it stopped. */
export async function pausePosts(pageIds: string[], userId: string) {
  const rows = await q<{ page_id: string }>(
    "UPDATE post_automations SET paused_at = now(), paused_by = $2 WHERE enabled AND paused_at IS NULL AND page_id = ANY($1::text[]) RETURNING page_id",
    [pageIds, userId],
  );
  return rows.map((r) => r.page_id);
}
/** A time that came round while it was paused is not made up for. */
export const resumePosts = (pageId: string) =>
  q("UPDATE post_automations SET paused_at = NULL, paused_by = NULL, armed_at = now() WHERE page_id = $1 AND paused_at IS NOT NULL", [pageId]);

// ---- Running it --------------------------------------------------------------------------------

type Ask = Pick<PostAutomationSettings, "posts" | "characterId" | "steer">;
const BUSY = "It is planning this Page’s week right now.";

/**
 * Plans the week from tomorrow, by the Page's own calendar. Returns the plan, or null when the week already has its posts.
 * `scheduled` also asks that it is still on, so a pause or a second job in the meantime wins.
 */
async function run(pageId: string, ask: Ask, userId: string | null, stop: AbortSignal, scheduled: boolean): Promise<string | null> {
  const claimed = await one(
    `UPDATE post_automations SET running_since = now(), problem = NULL ${scheduled ? ", last_run_at = now()" : ""}
     WHERE page_id = $1 AND (running_since IS NULL OR running_since <= now() - ${STUCK})
       ${scheduled ? "AND enabled AND paused_at IS NULL AND (last_run_at IS NULL OR last_run_at < now() - interval '1 hour')" : ""} RETURNING 1 AS ok`,
    [pageId],
  );
  if (!claimed) {
    if (scheduled) return null;
    throw new StudioError(BUSY, 409);
  }
  let problem: string | null = null;
  try {
    await check(pageId, ask.characterId);
    const tz = await timezoneFor(pageId);
    const plan = { start: weekAfter(new Date(), tz), tz, posts: ask.posts, characterId: ask.characterId!, steer: ask.steer };
    const id = await forUser(userId, () => draftWeek(pageId, userId, plan, stop, { automatic: true }));
    if (id) await q("UPDATE post_automations SET last_run_at = now() WHERE page_id = $1", [pageId]);
    return id;
  } catch (e) {
    problem = scheduled ? (stop.aborted ? STOPPED_HALFWAY : e instanceof Error ? e.message : String(e)) : null;
    throw e;
  } finally {
    await q("UPDATE post_automations SET running_since = NULL, problem = $2 WHERE page_id = $1", [pageId, problem]);
  }
}

/** "Plan next week now", with what the form says. */
export async function runNow(pageId: string, ask: Ask, userId: string, stop: AbortSignal) {
  await q("INSERT INTO post_automations (page_id, weekday, hour, posts, updated_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [pageId, DEFAULTS.weekday, DEFAULTS.hour, DEFAULTS.posts, userId]);
  const id = await run(pageId, ask, userId, stop, false);
  if (!id) throw new StudioError("The next seven days already have their posts.", 409);
  return id;
}

/** Every Page whose time has come, one after another. A failed run is shown on its line and waits for next week: trying again costs money. */
export async function runDuePosts(budgetMs = 120_000, now = new Date()) {
  const started = Date.now();
  const rows = await q<Row>(`${SELECT} JOIN pages p ON p.id = a.page_id WHERE a.enabled AND a.paused_at IS NULL AND p.token_enc IS NOT NULL ORDER BY a.last_run_at NULLS FIRST`);
  let planned = 0;
  let failed = 0;
  for (const r of rows) {
    if (Date.now() - started > budgetMs) break; // the rest are still due in five minutes
    await inPageWorkspace(r.page_id, async () => {
      try {
        if (!isDue(r, [r.armed_at, r.last_run_at], now, await timezoneFor(r.page_id))) return;
        if (await run(r.page_id, settingsOf(r), r.updated_by, AbortSignal.timeout(150_000), true)) planned++;
      } catch (e) {
        failed++;
        console.warn("Post automation failed:", e instanceof Error ? e.message : e);
      }
    });
  }
  return { planned, failed };
}
