import { waitUntil } from "@vercel/functions";
import { getUser, type User } from "../auth.js";
import { config } from "../config.js";
import { one, q, tx } from "../db.js";
import type { InstagramAsk } from "../instagram/plan.js";
import { currentWorkspace, inWorkspace } from "../workspace.js";
import type { YouTubeAsk } from "../youtube/plan.js";
import { COLS, fromRow, propose, type Action, type ActionInput } from "./actions.js";
import type { ToolName } from "./catalog.js";
import type { Connection } from "./connections.js";
import { carryOut, LAST_ROUND_MS, messageOf, VIDEO_BUDGET_MS } from "./perform.js";

/**
 * Several videos an AI app prepared as one request (Figma 109): the person sees one list and says yes once. Every video
 * stays a request of its own in ai_actions, so the log, the guard against posting twice and the work itself are the ones
 * a single video has. The list only says which requests belong together, whether a yes is in force, and who is sending.
 *
 * After the yes they go out one after the other. While that runs the person can stop the rest; what is posted stays posted.
 *
 * A list can also hold scheduled posts to delete (Figma 109 F): the same list, with `delete_post` requests in it. The
 * words change, and it is never approved on the AI app's word (groupCard.ts).
 */

export const MAX_POSTS = 20;

export interface Group {
  id: string;
  connectionId: string;
  /** The AI app's name. */
  app: string;
  approvedAt: string | null;
  stoppedAt: string | null;
  replacedAt: string | null;
  createdAt: string;
}
export type GroupRow = Action & { pageName: string | null; seconds: number | null };

/** A video for the list, or the reason it can't be in it. */
export type Prepared = { tool: ToolName; pageId: string; title: string; summary: string } & ({ input: ActionInput; again?: boolean } | { problem: string });

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);
const LEFT_OUT = "Left out";

/** Writes the list down. A video that can't go gets a line too, so the person sees it and why. */
export async function createGroup(c: Connection, posts: Prepared[]): Promise<string> {
  const g = (await one<{ id: string }>("INSERT INTO ai_groups (workspace_id, connection_id) VALUES ($1, $2) RETURNING id", [c.workspaceId, c.id]))!;
  for (const [at, p] of posts.entries()) {
    let problem = "problem" in p ? p.problem : null;
    if (!("problem" in p)) {
      const { action, existing } = await propose(c, p.tool, p.input, p.summary, { allowDuplicate: p.again });
      if (existing && action.status !== "waiting") problem = "The same post already went out, or may have, in the last 24 hours. Nothing new is sent.";
      else if (action.groupId === g.id) problem = "It is in this list twice.";
      else if (action.groupId && !(await q("UPDATE ai_groups SET replaced_at = now(), card_code = NULL WHERE id = $1 AND approved_at IS NULL RETURNING id", [action.groupId])).length) problem = "It is already going out from an earlier list.";
      else if ((await q("UPDATE ai_actions SET group_id = $2, group_at = $3 WHERE id = $1 AND status = 'waiting' RETURNING id", [action.id, g.id, at])).length) continue;
      else problem = "It was settled at this very moment.";
    }
    await q(
      "INSERT INTO ai_actions (workspace_id, connection_id, user_id, page_id, tool, status, summary, input, error, group_id, group_at, finished_at) VALUES ($1, $2, $3, $4, $5, 'refused', $6, $7, $8, $9, $10, now())",
      [c.workspaceId, c.id, c.userId, p.pageId, p.tool, p.summary.slice(0, 500), JSON.stringify({ page_id: p.pageId, title: p.title }), problem!.slice(0, 500), g.id, at],
    );
  }
  return g.id;
}

/** A list of the open workspace with its videos in order; with a connection, only one of its own. A video tried again shows as its newest try. */
export async function getGroup(id: string, connectionId?: string): Promise<{ group: Group; rows: GroupRow[] } | null> {
  const g = await one<Record<string, unknown>>(
    "SELECT g.id, g.connection_id, g.approved_at, g.stopped_at, g.replaced_at, g.created_at, c.client_name FROM ai_groups g JOIN ai_connections c ON c.id = g.connection_id WHERE g.id = $1 AND g.workspace_id = $2 AND ($3::uuid IS NULL OR g.connection_id = $3)",
    [id, currentWorkspace(), connectionId ?? null],
  );
  if (!g) return null;
  const rows = await q<Record<string, unknown>>(
    `SELECT DISTINCT ON (a.group_at) ${COLS}, p.name AS page_name, b.duration_sec FROM ai_actions a LEFT JOIN pages p ON p.id = a.page_id AND p.workspace_id = a.workspace_id
     LEFT JOIN batches b ON b.id = a.input->>'upload_id' AND b.workspace_id = a.workspace_id WHERE a.group_id = $1 AND a.workspace_id = $2 ORDER BY a.group_at, a.created_at DESC`,
    [id, currentWorkspace()],
  );
  return {
    group: { id: g.id as string, connectionId: g.connection_id as string, app: g.client_name as string, approvedAt: iso(g.approved_at), stoppedAt: iso(g.stopped_at), replacedAt: iso(g.replaced_at), createdAt: iso(g.created_at)! },
    rows: rows.map((r) => ({ ...fromRow(r), pageName: (r.page_name as string | null) ?? null, seconds: r.duration_sec == null ? null : Number(r.duration_sec) })),
  };
}

// ---- What the person sees ---------------------------------------------------------------------------

export type Phase = "asking" | "posting" | "stopped" | "settled" | "declined" | "replaced";
export interface RowView {
  id: string;
  title: string;
  page: string;
  pageId: string | null;
  /** "Reel, also on YouTube" */
  kind: string;
  /** The caption, while it waits. */
  words: string;
  /** "0:42 · YouTube title: …" */
  detail: string;
  when: string | null;
  state: "waiting" | "running" | "done" | "failed" | "unknown" | "cant";
  /** Why it can't go or didn't. */
  reason: string | null;
  /** What the row says at its right, when it needs attention. */
  mark: { text: string; tone: "warn" | "bad" | "plain" } | null;
  /** Its thumbnail in storage; never sent out as it is. */
  thumb: string | null;
  url: string | null;
}
export interface GroupView {
  id: string;
  app: string;
  createdAt: string;
  phase: Phase;
  /** Every video has a set time, so the words say "schedule". */
  scheduling: boolean;
  /** It holds scheduled posts to delete, not videos to post. */
  deleting: boolean;
  /** "8 Pages · Facebook and YouTube" */
  places: string;
  title: string;
  lead: { strong?: string; text?: string; at?: string; tone?: "ok" | "warn" | "bad" } | null;
  /** "None is marked as made with AI." */
  ai: string;
  /** How many a yes would send, a stop would hold back, and a new try would send again. */
  waiting: number;
  running: number;
  done: number;
  failed: number;
  /** A yes is in force and something still waits: it can be stopped. */
  stoppable: boolean;
  rows: RowView[];
  /** How many rows show before the rest is folded, and what the fold is called ("9 more…"). */
  show: number;
  fold: string;
}

export const videos = (n: number) => (n === 1 ? "1 video" : `${n} videos`);
export const scheduledPosts = (n: number) => (n === 1 ? "1 scheduled post" : `${n} scheduled posts`);
/** Whether a list is one of scheduled posts to delete. */
export const deletesPosts = (rows: Pick<Action, "tool">[]) => rows.some((a) => a.tool === "delete_post");
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const list = (names: string[]) => names.join(", ").replace(/, ([^,]+)$/, " and $1");
const madeWithAi = (a: Action) => a.input.ai_label === true || (a.input.youtube as YouTubeAsk | undefined)?.syntheticMedia === true || (a.input.instagram as InstagramAsk | undefined)?.aiGenerated === true;
const alsoOn = (a: Action) => [a.input.youtube && "YouTube", a.input.instagram && "Instagram"].filter((x): x is string => typeof x === "string");
const thumbOf = (a: Action) => (typeof a.input.thumb_path === "string" && a.input.thumb_path.startsWith("batches/") ? a.input.thumb_path : null);
const linkOf = (a: Action) => {
  const p = typeof a.result?.permalink === "string" ? a.result.permalink : null;
  const url = p && URL.canParse(p, "https://www.facebook.com") ? new URL(p, "https://www.facebook.com") : null;
  return url?.protocol === "https:" && /(^|\.)facebook\.com$/.test(url.hostname) ? url.href : null;
};

/** The list as it stands, in words: the card in the chat and the page in Page Manager both draw this. */
export function viewOf(group: Group, all: GroupRow[]): GroupView {
  // A video nobody answered in time no longer waits. One that was left out or declined by itself only shows when nothing else is left.
  const now = Date.now();
  const timely = all.map((a) => (a.status === "waiting" && a.expiresAt && Date.parse(a.expiresAt) < now ? { ...a, status: "declined" as const, error: "Nobody approved it in time." } : a));
  const rows = timely.some((a) => a.status !== "declined" && a.status !== "refused") ? timely.filter((a) => a.status !== "declined") : timely.filter((a) => !a.error?.startsWith(LEFT_OUT) || timely.every((x) => x.status === "declined"));
  const by = (...s: Action["status"][]) => rows.filter((a) => s.includes(a.status));
  const [waiting, running, done, failed, unknown, cant] = [by("waiting"), by("running"), by("done"), by("failed"), by("unknown"), by("refused")];
  const went = done.length + failed.length + unknown.length;
  const phase: Phase =
    !waiting.length && !running.length ? (went ? "settled" : group.replacedAt ? "replaced" : "declined")
    : group.approvedAt || running.length ? "posting"
    : went || group.stoppedAt ? "stopped"
    : "asking";
  const going = rows.length - cant.length - by("declined").length;
  const live = rows.filter((a) => a.status !== "refused" && a.status !== "declined");
  const deleting = deletesPosts(all);
  const scheduling = !deleting && live.length > 0 && live.every((a) => typeof a.input.scheduled_for === "string");
  const [verb, posted] = deleting ? ["delete", "deleted"] : scheduling ? ["schedule", "scheduled"] : ["post", "posted"];
  const things = deleting ? scheduledPosts : videos;
  const is = (k: number) => (k === 1 ? "is" : "are");
  const bad = failed.length + unknown.length;
  const pages = new Set(rows.map((a) => a.pageId)).size;
  const platforms = ["Facebook", ...["YouTube", "Instagram"].filter((p) => rows.some((a) => alsoOn(a).includes(p)))];
  const ai = live.filter(madeWithAi).length;
  const minority = ai > 0 && ai < live.length ? ai * 2 <= live.length : null;

  const row = (a: GroupRow): RowView => {
    const state = a.status === "refused" ? "cant" : a.status === "declined" ? "waiting" : (a.status as RowView["state"]);
    const reason = state === "cant" || state === "failed" ? (a.error ?? (deleting ? "It can’t be deleted here." : "It can’t be posted.")) : state === "unknown" ? "No answer from Facebook" : null;
    const yt = a.input.youtube as YouTubeAsk | undefined;
    const mark: RowView["mark"] =
      state === "cant" ? { text: `Can’t ${verb}`, tone: "bad" }
      : state === "failed" ? { text: `Not ${posted}`, tone: "bad" }
      : state === "unknown" ? { text: `May be ${posted}`, tone: "warn" }
      : phase !== "asking" || deleting ? null
      : !a.input.thumb_path ? { text: "No thumbnail", tone: "warn" }
      : minority !== null && madeWithAi(a) === minority ? { text: minority ? "Made with AI" : "Not marked as AI", tone: "plain" }
      : null;
    return {
      id: a.id,
      title: String(a.input.title ?? (deleting ? "A scheduled post" : "Video")),
      page: a.pageName ?? "A Page",
      pageId: a.pageId,
      kind: deleting ? (a.input.video === true ? "Video" : a.input.video === false ? "Post" : "") : state === "cant" && !a.input.message ? "" : [a.tool === "publish_reel" ? "Reel" : "Video", alsoOn(a).length ? `also on ${list(alsoOn(a))}` : ""].filter(Boolean).join(", "),
      words: typeof a.input.message === "string" ? a.input.message : "",
      detail: [a.seconds ? clock(a.seconds) : "", yt ? `YouTube title: ${yt.title}` : ""].filter(Boolean).join(" · "),
      // Once it is deleted, the time it was due says nothing any more.
      when: typeof a.input.scheduled_for === "string" && !(deleting && state === "done") ? a.input.scheduled_for : null,
      state,
      reason,
      mark,
      thumb: thumbOf(a),
      url: state === "done" ? linkOf(a) : null,
    };
  };

  const shown = phase === "stopped" ? rows.filter((a) => a.status !== "done") : phase === "settled" && bad ? [...failed, ...unknown, ...rows.filter((a) => !["failed", "unknown"].includes(a.status))] : rows;
  const n = rows.length;
  const lastAt = done.map((a) => a.finishedAt).filter((x): x is string => !!x).sort().at(-1);
  const firstCant = cant[0];
  const view: Pick<GroupView, "title" | "lead" | "show" | "fold"> =
    phase === "posting" ? { title: `${deleting ? "Deleting" : scheduling ? "Scheduling" : "Posting"} ${things(going)}`, lead: { strong: `${done.length} of ${going} ${posted}.`, ...(group.approvedAt ? {} : { text: "Stopping after this one." }) }, show: 4, fold: "more…" }
    : phase === "settled" && !bad ? { title: `${things(done.length)} ${posted}`, lead: deleting ? { strong: done.length === 1 ? "Deleted at" : `All ${done.length} deleted at`, at: lastAt, tone: "ok" } : scheduling ? { strong: done.length === 1 ? "Scheduled." : `All ${done.length} scheduled.`, tone: "ok" } : { strong: done.length === 1 ? "Posted at" : `All ${done.length} posted at`, at: lastAt, tone: "ok" }, show: 4, fold: "more…" }
    : phase === "settled" ? { title: `${done.length} of ${going} ${deleting ? "scheduled posts" : "videos"} ${posted}`, lead: { strong: deleting ? `${bad} ${bad === 1 ? "wasn’t" : "weren’t"} deleted.` : `${bad} didn’t go.`, text: done.length ? `The other ${done.length} ${is(done.length)} ${deleting ? "gone" : posted}.` : "", tone: "warn" }, show: Math.min(bad, 6), fold: `${posted}…` }
    : phase === "stopped" ? { title: `Stopped after ${things(done.length)}`, lead: { strong: "Stopped.", text: `${done.length} ${done.length === 1 ? "is" : "are"} ${posted}, ${waiting.length} ${waiting.length === 1 ? "is" : "are"} not.` }, show: 3, fold: `more not ${posted}…` }
    : {
        title: `${things(n)} to ${verb}`,
        lead: phase === "replaced" ? { strong: "This card is out of date.", text: "A newer list took its place." }
          : phase === "declined" ? { text: all.some((a) => a.error?.startsWith("Declined in ")) ? "Declined." : cant.length === n && firstCant ? firstCant.error ?? "" : "Nobody approved it in time." }
          : firstCant ? { strong: `${cant.length} can’t be ${posted}${deleting ? " here" : ""}.`, text: firstCant.error ?? "", tone: "warn" }
          : null,
        show: 6,
        fold: "more…",
      };
  return {
    id: group.id,
    app: group.app,
    createdAt: group.createdAt,
    phase,
    scheduling,
    deleting,
    places: `${pages === 1 ? (rows[0]?.pageName ?? "1 Page") : `${pages} Pages`} · ${list(platforms)}`,
    ...view,
    ai: !live.length ? "" : deleting ? "Deleting can’t be undone. Posts that are already up are not touched." : ai === 0 ? (live.length === 1 ? "It isn’t marked as made with AI." : "None is marked as made with AI.") : ai === live.length ? (ai === 1 ? "It is marked as made with AI." : "All are marked as made with AI.") : `${ai} of ${live.length} are marked as made with AI.`,
    waiting: waiting.length,
    running: running.length,
    done: done.length,
    failed: failed.length,
    stoppable: !!group.approvedAt && waiting.length > 0,
    rows: shown.map(row),
  };
}

// ---- The person's answers ---------------------------------------------------------------------------

/** A yes to what still waits, but for the videos left out. False when a yes is already in force, nothing waits, or the list is gone. */
export async function approveGroup(id: string, user: User, leaveOut: string[], where: string): Promise<boolean> {
  const ok = await tx(async (c) => {
    const g = await c.query("UPDATE ai_groups SET approved_at = now(), approved_by = $2, stopped_at = NULL, card_code = NULL WHERE id = $1 AND workspace_id = $3 AND approved_at IS NULL AND replaced_at IS NULL AND EXISTS (SELECT 1 FROM ai_actions a WHERE a.group_id = ai_groups.id AND a.status = 'waiting' AND a.expires_at > now()) RETURNING id", [id, user.id, user.workspaceId]);
    if (!g.rows.length) return false;
    if (leaveOut.length) await c.query("UPDATE ai_actions SET status = 'declined', approved_by = $3, error = $4, finished_at = now() WHERE group_id = $1 AND id = ANY($2::uuid[]) AND status = 'waiting'", [id, leaveOut, user.id, `${LEFT_OUT} in ${where}.`]);
    return true;
  });
  if (ok) kick(id);
  return ok;
}

/** A no to everything that waits. Not while a yes is in force: then it is stopped instead. */
export async function declineGroup(id: string, user: User, where: string): Promise<boolean> {
  return (
    (await q(
      "UPDATE ai_actions a SET status = 'declined', approved_by = $2, error = $3, finished_at = now() FROM ai_groups g WHERE a.group_id = $1 AND g.id = a.group_id AND g.workspace_id = $4 AND g.approved_at IS NULL AND a.status = 'waiting' RETURNING a.id",
      [id, user.id, `Declined in ${where}.`, user.workspaceId],
    )).length > 0
  );
}

/** Nothing more is started. The video that is going out right now still finishes, and what is posted stays posted. */
export async function stopGroup(id: string): Promise<boolean> {
  return (await q("UPDATE ai_groups SET approved_at = NULL, stopped_at = now(), card_code = NULL WHERE id = $1 AND workspace_id = $2 AND approved_at IS NOT NULL RETURNING id", [id, currentWorkspace()])).length > 0;
}

/**
 * Sends again what failed for certain. Each gets a new request of its own in the same place of the list; one that may
 * have gone through is never tried again from here.
 */
export async function retryGroup(id: string, c: Connection, user: User): Promise<number> {
  const found = await getGroup(id, c.id);
  if (!found || found.group.approvedAt || found.group.replacedAt) return 0;
  let again = 0;
  for (const a of found.rows.filter((r) => r.status === "failed")) {
    const { action, existing } = await propose(c, a.tool, a.input, a.summary);
    if (existing && action.status !== "waiting") continue;
    again += (await q("UPDATE ai_actions SET group_id = $2, group_at = $3 WHERE id = $1 AND status = 'waiting' RETURNING id", [action.id, id, a.groupAt])).length;
  }
  if (again) await approveGroup(id, user, [], c.clientName);
  return again;
}

// ---- Sending ----------------------------------------------------------------------------------------

const sending = new Set<Promise<void>>();
/** For tests: until nothing is being sent from here any more. */
export const groupsIdle = async () => {
  while (sending.size) await Promise.all(sending);
};

/** Starts sending, unless someone already is. The request that asked doesn't wait for it. */
export function kick(id: string) {
  const job: Promise<void> = runGroup(id)
    .catch((e: unknown) => console.warn("[ai apps] a list stopped:", messageOf(e)))
    .finally(() => sending.delete(job));
  sending.add(job);
  if (config.isVercel) waitUntil(job);
}

/**
 * Sends what waits in an approved list, in order, until it is through, stopped, or this function's time is nearly up.
 * Only one sender at a time holds the list; the card's next look or the upkeep job carries on.
 */
export async function runGroup(id: string, budgetMs = 240_000): Promise<void> {
  const started = Date.now();
  const held = await one<{ workspace_id: string; approved_by: string | null }>(
    "UPDATE ai_groups SET busy_until = now() + interval '6 minutes' WHERE id = $1 AND approved_at IS NOT NULL AND (busy_until IS NULL OR busy_until < now()) RETURNING workspace_id, approved_by",
    [id],
  );
  if (!held) return;
  try {
    await inWorkspace(held.workspace_id, async () => {
      // Publishing is the super admin's alone (role table in DEPLOY.md), also minutes after the yes.
      const user = held.approved_by ? await getUser(held.approved_by) : null;
      if (!user || user.status !== "active" || user.role !== "owner") return void (await stopGroup(id));
      for (;;) {
        const left = budgetMs - (Date.now() - started);
        if (left < LAST_ROUND_MS + 10_000) return;
        const next = await one<{ id: string }>(
          "SELECT a.id FROM ai_actions a JOIN ai_groups g ON g.id = a.group_id WHERE a.group_id = $1 AND g.approved_at IS NOT NULL AND a.status = 'waiting' AND a.expires_at > now() ORDER BY a.group_at LIMIT 1",
          [id],
        );
        // Through: the yes has done its work, so what failed can be tried again with a new one.
        if (!next) return void (await q("UPDATE ai_groups SET approved_at = NULL WHERE id = $1", [id]));
        const after = await carryOut(next.id, user, Math.min(VIDEO_BUDGET_MS, left - LAST_ROUND_MS));
        // Still waiting: it couldn't be taken, for example because the app's access ended. Going on would never end.
        if (after.status === "waiting") return void (await stopGroup(id));
      }
    });
  } finally {
    await q("UPDATE ai_groups SET busy_until = NULL WHERE id = $1", [id]);
  }
}

/** Approved lists nobody is sending: the function that started them ran out of time. Runs with the upkeep, every few minutes. */
export async function settleGroups() {
  const rows = await q<{ id: string }>(
    `SELECT g.id FROM ai_groups g WHERE g.approved_at IS NOT NULL AND (g.busy_until IS NULL OR g.busy_until < now())
       AND EXISTS (SELECT 1 FROM ai_actions a WHERE a.group_id = g.id AND a.status = 'waiting' AND a.expires_at > now()) ORDER BY g.approved_at LIMIT 1`,
  );
  // One list and room for one more video each time, so the upkeep stays short; a large video is handed to settleMovies() after a short start.
  for (const r of rows) await runGroup(r.id, LAST_ROUND_MS + 25_000);
}
