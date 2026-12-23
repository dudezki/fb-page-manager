import { zonedParts, zonedToUtc } from "../analytics/time.js";
import { config } from "../config.js";
import { one, q, tx } from "../db.js";
import { countChanges, Graph, withSigns, type CustomerSigns, type Graph as WorkflowGraph } from "./graph.js";
import { logEvent } from "./handover.js";
import { readSettings, readSigns, type AutomationSettings } from "./settings.js";
import type { Snapshot } from "./snapshot.js";
import type { PathStep } from "./walk.js";

/** Automation storage: a Page's switch and limits, its workflow versions, the runs and the activity log. */

export class AutomationError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

export type Mode = "off" | "test" | "on";
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);

// ---- The Page's switch, pause and limits -------------------------------------------------------

export interface PageAutomation {
  mode: Mode;
  /** Set while paused; `mode` keeps what it goes back to. */
  paused: { at: string; by: string | null; reason: string | null } | null;
  settings: AutomationSettings;
  /** What its old switches for "Seen" and "typing…" said. A Collect details step, which has no capabilities, still follows them. */
  signs: Required<CustomerSigns>;
}

export async function getAutomation(pageId: string): Promise<PageAutomation> {
  const r = await one<{ mode: Mode; paused_at: Date | null; paused_reason: string | null; by: string | null; settings: unknown }>(
    `SELECT a.mode, a.paused_at, a.paused_reason, a.settings, COALESCE(NULLIF(u.name, ''), u.email) AS by
     FROM automation_pages a LEFT JOIN users u ON u.id = a.paused_by WHERE a.page_id = $1`,
    [pageId],
  );
  return {
    mode: r?.mode ?? "off",
    paused: r?.paused_at ? { at: iso(r.paused_at)!, by: r.by, reason: r.paused_reason } : null,
    settings: readSettings(r?.settings),
    signs: readSigns(r?.settings),
  };
}

/** Chats the assistant had go back to the team the moment it stops: an unanswered one counts as waiting, one it answered is done. */
const RELEASE = "UPDATE inbox_threads SET handler = 'none', handler_at = NULL, unread = unread AND needs_reply WHERE page_id = ANY($1::text[]) AND handler = 'assistant'";

/** Off, Test or On. On is refused for every Page while automatic sending is locked (AUTOMATIC_SENDING, see DEPLOY.md). */
export async function setMode(pageId: string, mode: Mode, userId: string) {
  if (mode === "on" && !config.automaticSending) throw new AutomationError("Automatic sending is locked. It waits for the test from a Facebook account with no role on the app.");
  if (mode !== "off" && !(await liveWorkflow(pageId))) throw new AutomationError("Deploy the workflow first. Until then there is nothing to run.");
  await q(
    `INSERT INTO automation_pages (page_id, mode, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (page_id) DO UPDATE SET mode = EXCLUDED.mode, updated_by = EXCLUDED.updated_by, updated_at = now(), paused_at = NULL, paused_by = NULL, paused_reason = NULL`,
    [pageId, mode, userId],
  );
  await q(RELEASE, [[pageId]]);
  await logEvent({ pageId, kind: "mode", detail: mode, userId });
}

/** Over what is stored, so the old switches for "Seen" and "typing…" stay for the workflows that still need them. */
export async function saveAutomationSettings(pageId: string, settings: AutomationSettings, userId: string) {
  await q(
    `INSERT INTO automation_pages (page_id, settings, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (page_id) DO UPDATE SET settings = automation_pages.settings || EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [pageId, JSON.stringify(settings), userId],
  );
}

/** Pauses these Pages (null: every Page). `userId` null: the assistant paused itself, for `reason`. Returns the Pages it stopped. */
export async function pause(pageIds: string[], userId: string | null, reason: string | null = null): Promise<string[]> {
  const rows = await q<{ page_id: string }>(
    `UPDATE automation_pages SET paused_at = now(), paused_by = $2, paused_reason = $3
     WHERE mode <> 'off' AND paused_at IS NULL AND page_id = ANY($1::text[]) RETURNING page_id`,
    [pageIds, userId, reason],
  );
  const ids = rows.map((r) => r.page_id);
  if (ids.length) await q(RELEASE, [ids]);
  for (const pageId of ids) await logEvent({ pageId, kind: "pause", detail: reason, userId });
  return ids;
}

export async function resume(pageId: string, userId: string): Promise<boolean> {
  const r = await one("UPDATE automation_pages SET paused_at = NULL, paused_by = NULL, paused_reason = NULL WHERE page_id = $1 AND paused_at IS NOT NULL RETURNING 1 AS ok", [pageId]);
  if (r) await logEvent({ pageId, kind: "resume", userId });
  return !!r;
}

// ---- Workflows ---------------------------------------------------------------------------------

export interface Version {
  id: string;
  live: boolean;
  deployedAt: string;
}

/** The settings of a workflow's Page, to read an older workflow with. */
const PAGE_SETTINGS = "(SELECT a.settings FROM automation_pages a WHERE a.page_id = automation_workflows.page_id) AS page_settings";
const parsed = (r: { graph: unknown; page_settings: unknown } | null | undefined): WorkflowGraph | null => {
  const g = Graph.safeParse(r?.graph);
  return g.success ? withSigns(g.data, readSigns(r!.page_settings)) : null;
};

interface WorkflowRow extends Record<string, unknown> {
  id: string;
  graph: unknown;
  page_settings: unknown;
  deployed_at: Date;
}
export interface LiveWorkflow {
  id: string;
  graph: WorkflowGraph;
  deployedAt: string;
}
function workflowOf(r: WorkflowRow | null | undefined): LiveWorkflow | null {
  const graph = parsed(r);
  return r && graph ? { id: r.id, graph, deployedAt: r.deployed_at.toISOString() } : null;
}

export async function liveWorkflow(pageId: string): Promise<LiveWorkflow | null> {
  return workflowOf(await one<WorkflowRow>(`SELECT id, graph, deployed_at, ${PAGE_SETTINGS} FROM automation_workflows WHERE page_id = $1 AND status = 'live'`, [pageId]));
}

export async function getWorkflow(pageId: string) {
  const rows = await q<{ id: string; status: "draft" | "live" | "old"; graph: unknown; page_settings: unknown; deployed_at: Date | null }>(
    `SELECT id, status, CASE WHEN status <> 'old' THEN graph END AS graph, deployed_at, ${PAGE_SETTINGS} FROM automation_workflows
     WHERE page_id = $1 ORDER BY deployed_at DESC NULLS FIRST LIMIT 21`,
    [pageId],
  );
  const graphOf = (s: string) => parsed(rows.find((r) => r.status === s));
  const [draft, live] = [graphOf("draft"), graphOf("live")];
  return {
    draft,
    changes: draft ? countChanges(draft, live) : 0,
    versions: rows.filter((r) => r.status !== "draft").map((r): Version => ({ id: r.id, live: r.status === "live", deployedAt: iso(r.deployed_at)! })),
  };
}

export async function getDraftGraph(pageId: string): Promise<WorkflowGraph> {
  const r = await one<{ graph: unknown; page_settings: unknown }>(`SELECT graph, ${PAGE_SETTINGS} FROM automation_workflows WHERE page_id = $1 AND status = 'draft'`, [pageId]);
  const graph = parsed(r);
  if (!graph) throw new AutomationError("This Page has no workflow yet. Start from the ready-made one.", 404);
  return graph;
}

export const saveDraftGraph = (pageId: string, graph: WorkflowGraph) =>
  q(
    `INSERT INTO automation_workflows (page_id, status, graph) VALUES ($1, 'draft', $2)
     ON CONFLICT (page_id) WHERE status = 'draft' DO UPDATE SET graph = EXCLUDED.graph, updated_at = now()`,
    [pageId, JSON.stringify(graph)],
  );

/** Puts the draft live. The version it replaces stays, to roll back to. */
export async function deploy(pageId: string, graph: WorkflowGraph, userId: string) {
  await tx(async (c) => {
    await c.query("SELECT 1 FROM pages WHERE id = $1 FOR UPDATE", [pageId]);
    await c.query("UPDATE automation_workflows SET status = 'old' WHERE page_id = $1 AND status = 'live'", [pageId]);
    await c.query("INSERT INTO automation_workflows (page_id, status, graph, deployed_at, deployed_by) VALUES ($1, 'live', $2, now(), $3)", [pageId, JSON.stringify(graph), userId]);
  });
  await logEvent({ pageId, kind: "deploy", userId });
}

/** Makes an older version live again and leaves the draft alone. `check` may refuse it. */
export async function rollBack(pageId: string, versionId: string, userId: string, check: (g: WorkflowGraph) => void) {
  const r = await one<{ graph: unknown; page_settings: unknown; deployed_at: Date }>(`SELECT graph, deployed_at, ${PAGE_SETTINGS} FROM automation_workflows WHERE id = $1 AND page_id = $2 AND status = 'old'`, [versionId, pageId]);
  if (!r) throw new AutomationError("That version is no longer here.", 404);
  const graph = parsed(r);
  if (!graph) throw new AutomationError("That version was made by an older app and can’t run any more.");
  check(graph);
  await tx(async (c) => {
    await c.query("SELECT 1 FROM pages WHERE id = $1 FOR UPDATE", [pageId]);
    await c.query("UPDATE automation_workflows SET status = 'old' WHERE page_id = $1 AND status = 'live'", [pageId]);
    await c.query("UPDATE automation_workflows SET status = 'live' WHERE id = $1", [versionId]);
  });
  await saveDraftGraph(pageId, graph); // the canvas shows what customers get; the newer version stays in the list
  await logEvent({ pageId, kind: "rollback", detail: r.deployed_at.toISOString(), userId });
}

/** Throws the draft's changes away: it becomes the live version again. */
export async function discardDraft(pageId: string) {
  const live = await liveWorkflow(pageId);
  if (!live) throw new AutomationError("Nothing is deployed yet, so there is nothing to go back to.");
  await saveDraftGraph(pageId, live.graph);
}

// ---- Runs --------------------------------------------------------------------------------------

export type Outcome = "sent" | "test" | "handover" | "not_sent" | "skipped" | "failed";

/** Claims a message, so it is handled once however often Meta delivers it. Null when it was claimed before. */
export async function claimRun(o: { pageId: string; threadId: string; mid: string; mode: Exclude<Mode, "off">; at: Date; /** Its workflow and that one's trigger, where it now waits. */ on?: { workflowId: string; stepId: string } }): Promise<string | null> {
  const r = await one<{ id: string }>(
    `INSERT INTO automation_runs (page_id, thread_id, trigger_mid, mode, message_at, workflow_id, step_id, step_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (page_id, trigger_mid) DO NOTHING RETURNING id`,
    [o.pageId, o.threadId, o.mid, o.mode, o.at, o.on?.workflowId ?? null, o.on?.stepId ?? null],
  );
  return r?.id ?? null;
}

export interface RunEnd {
  /** Null: a newer message answers for this one, so it is not listed. */
  outcome: Outcome | null;
  reason?: string | null;
  workflowId?: string | null;
  path?: PathStep[];
  label?: string | null;
  why?: string | null;
  reply?: string | null;
  provider?: string | null;
  costUsd?: number | null;
  requestIds?: string[];
  /** Facebook's id of the reply it sent. */
  sentMid?: string | null;
}

/** Where a run is now, and the steps behind it. */
export const saveProgress = (id: string, stepId: string, path: PathStep[]) =>
  q("UPDATE automation_runs SET step_id = $2, step_at = now(), path = $3 WHERE id = $1 AND finished_at IS NULL", [id, stepId, JSON.stringify(path)]);

/** What the Agent a run is on has used so far. Kept as a last, open step of the path until the step is done. */
export const saveUsed = (id: string, path: PathStep[], on: PathStep) =>
  q("UPDATE automation_runs SET path = $2 WHERE id = $1 AND finished_at IS NULL", [id, JSON.stringify([...path, { ...on, open: true }])]);

/** In place of a step: every step is done and the reply is on its way to Facebook. The web app reads it as "Sending…". */
export const SENDING = "reply";

export async function finishRun(id: string, e: RunEnd): Promise<boolean> {
  const r = await one(
    `UPDATE automation_runs SET outcome = $2, reason = $3, workflow_id = $4, path = $5, step_label = $6, why = $7, reply_text = $8, provider = $9, cost_usd = $10,
       tokens = (SELECT sum(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0))::int FROM ai_spend WHERE id = ANY($11::uuid[])),
       duration_ms = GREATEST(0, extract(epoch FROM now() - started_at) * 1000)::int, finished_at = now(), sent_mid = $12
     WHERE id = $1 AND finished_at IS NULL RETURNING 1 AS ok`,
    [id, e.outcome, e.reason ?? null, e.workflowId ?? null, JSON.stringify(e.path ?? []), e.label ?? null, e.why || null, e.reply || null, e.provider ?? null, e.costUsd ?? null, e.requestIds ?? [], e.sentMid ?? null],
  );
  return !!r;
}

/** Last look before a reply goes out: false when the run was closed meanwhile, so a late one stays silent. */
export const stillOpen = async (id: string) => !!(await one("UPDATE automation_runs SET step_at = now() WHERE id = $1 AND finished_at IS NULL RETURNING 1 AS ok", [id]));

/** Which customer message each automatic reply in a chat was for, by their Facebook ids. */
export const answersIn = async (threadId: string) =>
  new Map((await q<{ sent_mid: string; trigger_mid: string }>("SELECT sent_mid, trigger_mid FROM automation_runs WHERE thread_id = $1 AND sent_mid IS NOT NULL ORDER BY started_at DESC LIMIT 60", [threadId])).map((r) => [r.sent_mid, r.trigger_mid]));

export const REFUSED = "Facebook refused the reply";
/** Whether Facebook refused this many replies in a row on a Page, counting from when it was last switched or resumed. */
export async function refusedInARow(pageId: string, n: number): Promise<boolean> {
  const r = await one<{ n: number }>(
    `SELECT count(*) FILTER (WHERE starts_with(reason, $3))::int AS n FROM (
       SELECT reason FROM automation_runs WHERE page_id = $1 AND mode = 'on' AND (sent_mid IS NOT NULL OR (outcome = 'failed' AND starts_with(reason, $3)))
         AND started_at > COALESCE((SELECT max(at) FROM automation_events WHERE page_id = $1 AND kind IN ('mode','resume')), '-infinity')
       ORDER BY finished_at DESC LIMIT $2) x`,
    [pageId, n, REFUSED],
  );
  return r!.n >= n;
}

/** Midnight of today in a time zone. */
export function dayStart(now: Date, tz: string): Date {
  const p = zonedParts(now, tz);
  return zonedToUtc(p.year, p.month, p.day, 0, tz);
}

/**
 * What counts toward the daily limits since `from`: every automatic reply, and every run that asked the AI, because a
 * held, failed or overtaken answer costs the same. Also the replies this chat had since then, and whether it ever had one.
 */
export async function dailyUse(pageId: string, threadId: string, mode: Mode, from: Date) {
  const r = await one<{ page: number; chat: number; replies: number; ever: boolean }>(
    `SELECT count(*) FILTER (WHERE today)::int AS page, count(*) FILTER (WHERE today AND here)::int AS chat,
            count(*) FILTER (WHERE today AND here AND replied)::int AS replies, COALESCE(bool_or(here AND replied), false) AS ever
     FROM (SELECT started_at >= $4 AS today, thread_id = $2 AS here, provider, reply_text IS NOT NULL AND COALESCE(outcome IN ('sent','test','handover'), false) AS replied
           FROM automation_runs WHERE page_id = $1 AND mode = $3 AND (started_at >= $4 OR thread_id = $2)) r
     WHERE replied OR provider IS NOT NULL`,
    [pageId, threadId, mode, from],
  );
  return r!;
}

// ---- Watching a run ----------------------------------------------------------------------------

/** A run that hasn't finished by now never will: its server stopped. */
const LOST = "2 minutes";
const RUN = `SELECT r.id, r.thread_id, t.person_name, r.mode, r.workflow_id, r.path, r.step_id, r.outcome, r.reason, r.reply_text, r.provider, r.cost_usd::float8 AS cost, r.started_at, r.finished_at,
    GREATEST(0, round(extract(epoch FROM now() - r.step_at) * 1000))::float8 AS step_ms, r.finished_at IS NOT NULL AS finished, r.started_at < now() - interval '${LOST}' AS late,
    (SELECT i.text FROM inbox_items i WHERE i.thread_id = r.thread_id AND i.fb_id = r.trigger_mid) AS message`;
const FROM_RUNS = "FROM automation_runs r JOIN inbox_threads t ON t.id = r.thread_id WHERE r.page_id = $1";

function runView(r: Record<string, unknown>) {
  const lost = !r.finished && !!r.late;
  const path = r.path as (PathStep & { open?: boolean })[];
  const open = path.find((p) => p.open);
  return {
    id: r.id as string,
    threadId: r.thread_id as string,
    who: (r.person_name as string) || "Someone on Facebook",
    message: (r.message as string) ?? null,
    at: iso(r.started_at)!,
    mode: r.mode as Mode,
    path: path.filter((p) => !p.open),
    /** What the Agent it is on has used so far. */
    using: open?.used ?? [],
    /** What the customer sees while that Agent answers. */
    signs: open?.signs ?? {},
    /** The step it is on, and for how long. */
    stepId: (r.step_id as string) ?? null,
    stepMs: (r.step_ms as number) ?? 0,
    finished: !!r.finished || lost,
    finishedAt: iso(r.finished_at),
    /** Null once finished: a newer message answers for this one. */
    outcome: lost ? ("failed" as const) : ((r.outcome as Outcome) ?? null),
    reason: lost ? "it took too long" : ((r.reason as string) ?? null),
    reply: (r.reply_text as string) ?? null,
    provider: (r.provider as string) ?? null,
    costUsd: (r.cost as number) ?? null,
  };
}

/**
 * What Watch live asks for every second: the run it follows (or the newest one), which run is newest, and the workflow
 * to draw when that isn't the one it has.
 */
export async function watch(pageId: string, o: { run?: string; workflow?: string }) {
  const [state, newest, followed] = await Promise.all([
    getAutomation(pageId),
    one(`${RUN} ${FROM_RUNS} AND (r.finished_at IS NULL OR r.outcome IS NOT NULL) ORDER BY r.started_at DESC, r.id LIMIT 1`, [pageId]),
    o.run ? one(`${RUN} ${FROM_RUNS} AND r.id = $2`, [pageId, o.run]) : null,
  ]);
  const row = (followed ?? newest) as Record<string, unknown> | null | undefined;
  const run = row ? runView(row) : null;
  // A run keeps the version it started with; between runs it is the one the next message gets.
  const own = row && (followed || !run!.finished) ? (row.workflow_id as string | null) : null;
  const drawn = (own && workflowOf(await one<WorkflowRow>(`SELECT id, graph, deployed_at, ${PAGE_SETTINGS} FROM automation_workflows WHERE id = $1 AND page_id = $2`, [own, pageId]))) || (await liveWorkflow(pageId));
  return {
    mode: state.mode,
    paused: state.paused,
    run,
    newestId: (newest?.id as string) ?? null,
    workflow: drawn && drawn.id !== o.workflow ? drawn : null,
  };
}

/** One run with the copy of the workflow it used; `snapshot` is null on runs from before copies were kept. */
export async function getRun(pageId: string, runId: string) {
  const r = await one<Record<string, unknown>>(`${RUN}, r.snapshot ${FROM_RUNS} AND r.id = $2`, [pageId, runId]);
  if (!r) throw new AutomationError("That run is no longer here.", 404);
  const s = r.snapshot as Snapshot | null;
  return { ...runView(r), snapshot: s && { ...s, graph: withSigns(s.graph, readSigns(s.settings)) } };
}

// ---- What the screens show ---------------------------------------------------------------------

/** One line per Page. `monthFrom` and each Page's day use the workspace and Page time zones. */
export async function overview(dayStarts: Record<string, Date>, monthFrom: Date) {
  const ids = Object.keys(dayStarts);
  const rows = await q<Record<string, unknown>>(
    `SELECT p.id, p.name, p.picture_url, (p.token_enc IS NOT NULL AND p.meta_app_secret_enc IS NOT NULL) AS receives,
            COALESCE(a.mode, 'off') AS mode, a.paused_at, a.paused_reason, COALESCE(NULLIF(u.name, ''), u.email) AS paused_by,
            r.today, r.month, r.last_reply,
            (SELECT count(*)::int FROM inbox_threads t WHERE t.page_id = p.id AND t.kind = 'message' AND t.handed_over_at IS NOT NULL) AS waiting
     FROM unnest($1::text[], $2::timestamptz[]) AS d(id, day)
     JOIN pages p ON p.id = d.id
     LEFT JOIN automation_pages a ON a.page_id = p.id
     LEFT JOIN users u ON u.id = a.paused_by
     LEFT JOIN LATERAL (
       SELECT count(*) FILTER (WHERE x.started_at >= d.day AND x.reply_text IS NOT NULL AND x.outcome IN ('sent','test','handover'))::int AS today,
              sum(x.cost_usd) FILTER (WHERE x.started_at >= $3)::float8 AS month,
              max(x.finished_at) FILTER (WHERE x.reply_text IS NOT NULL AND x.outcome IN ('sent','test','handover')) AS last_reply
       FROM automation_runs x WHERE x.page_id = p.id
     ) r ON true
     ORDER BY CASE COALESCE(a.mode, 'off') WHEN 'on' THEN 0 WHEN 'test' THEN 1 ELSE 2 END, p.name`,
    [ids, ids.map((i) => dayStarts[i]), monthFrom],
  );
  return rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    pictureUrl: (r.picture_url as string) ?? null,
    receives: r.receives as boolean,
    mode: r.mode as Mode,
    paused: r.paused_at ? { at: iso(r.paused_at)!, by: (r.paused_by as string) ?? null, reason: (r.paused_reason as string) ?? null } : null,
    repliesToday: Number(r.today ?? 0),
    waiting: Number(r.waiting ?? 0),
    monthCostUsd: (r.month as number) ?? null,
    lastReplyAt: iso(r.last_reply),
  }));
}

/** Whether Messenger messages can reach this Page: it is connected and its webhook has the app's secret. */
export async function receivesMessages(pageId: string): Promise<boolean> {
  return !!(await one("SELECT 1 AS ok FROM pages WHERE id = $1 AND token_enc IS NOT NULL AND meta_app_secret_enc IS NOT NULL", [pageId]));
}

export const ACTIVITY_FILTERS = ["all", "handover", "not_sent", "failed"] as const;
export const ACTIVITY_PAGE = 50;

export async function activity(pageId: string, o: { filter: (typeof ACTIVITY_FILTERS)[number]; from: Date; search: string; page: number }) {
  const like = o.search ? `%${o.search.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
  const RUNS = `FROM automation_runs r JOIN inbox_threads t ON t.id = r.thread_id
    WHERE r.page_id = $1 AND r.started_at >= $2 AND r.outcome IS NOT NULL AND ($3::text IS NULL OR t.person_name ILIKE $3)`;
  const ALL = `
    SELECT r.id, 'run' AS type, r.started_at AS at, r.thread_id, t.person_name AS who, r.mode, r.outcome, r.reason, r.why, r.step_label, r.reply_text, r.provider,
           r.cost_usd::float8 AS cost, r.tokens, r.path, r.message_at, r.finished_at, NULL::text AS event, NULL::text AS role,
           (SELECT i.text FROM inbox_items i WHERE i.thread_id = r.thread_id AND i.fb_id = r.trigger_mid) AS message
    ${RUNS} AND ($4 = 'all' OR r.outcome = $4)
    UNION ALL
    SELECT e.id, 'event', e.at, e.thread_id, COALESCE(NULLIF(u.name, ''), u.email, CASE e.kind WHEN 'take_over' THEN 'A person' ELSE 'The assistant' END), NULL, NULL, e.detail, NULL, NULL, NULL, NULL,
           NULL, NULL, NULL, NULL, NULL, e.kind, m.role, et.person_name
    FROM automation_events e LEFT JOIN users u ON u.id = e.user_id
         LEFT JOIN workspace_members m ON m.user_id = e.user_id AND m.workspace_id = (SELECT workspace_id FROM pages WHERE id = e.page_id) LEFT JOIN inbox_threads et ON et.id = e.thread_id
    WHERE e.page_id = $1 AND e.at >= $2 AND $4 = 'all' AND ($3::text IS NULL OR u.name ILIKE $3 OR u.email ILIKE $3 OR et.person_name ILIKE $3)`;
  const params = [pageId, o.from, like, o.filter];
  const [rows, total, sums] = await Promise.all([
    q<Record<string, unknown>>(`SELECT * FROM (${ALL}) x ORDER BY at DESC, id LIMIT ${ACTIVITY_PAGE} OFFSET $5`, [...params, o.page * ACTIVITY_PAGE]),
    one<{ n: number }>(`SELECT count(*)::int AS n FROM (${ALL}) x`, params),
    one<Record<Outcome, number> & { cost: number | null }>(
      `SELECT ${(["sent", "test", "handover", "not_sent", "skipped", "failed"] as const).map((x) => `count(*) FILTER (WHERE r.outcome = '${x}')::int AS ${x}`).join(", ")}, sum(r.cost_usd)::float8 AS cost ${RUNS}`,
      params.slice(0, 3),
    ),
  ]);
  return {
    rows: rows.map((r) => ({
      id: r.id as string,
      type: r.type as "run" | "event",
      at: iso(r.at)!,
      threadId: (r.thread_id as string) ?? null,
      who: (r.who as string) || "Someone on Facebook",
      mode: (r.mode as Mode) ?? null,
      outcome: (r.outcome as Outcome) ?? null,
      event: (r.event as string) ?? null,
      contributor: r.role === "contributor",
      reason: (r.reason as string) ?? null,
      why: (r.why as string) ?? null,
      step: (r.step_label as string) ?? null,
      reply: (r.reply_text as string) ?? null,
      provider: (r.provider as string) ?? null,
      costUsd: (r.cost as number) ?? null,
      tokens: (r.tokens as number) ?? null,
      path: (r.path as PathStep[]) ?? [],
      /** The customer's message; on an event, whose chat it was. */
      message: (r.message as string) ?? null,
      answeredInMs: r.finished_at && r.message_at ? Math.max(0, (r.finished_at as Date).getTime() - (r.message_at as Date).getTime()) : null,
    })),
    total: total!.n,
    page: o.page,
    pageSize: ACTIVITY_PAGE,
    totals: sums!,
  };
}
