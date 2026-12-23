import { randomUUID } from "node:crypto";
import { gatewayToken } from "../ai/gatewayKey.js";
import { one, q } from "../db.js";
import { getSettings } from "../settings.js";
import { currentWorkspace } from "../workspace.js";
import { currentPlanId, currentUserId } from "./context.js";
import { amount, generationCost, generationMs } from "./cost.js";
import { budgetLevel, daysIn, monthAndDay, paceUsd, sharePct, type BudgetLevel } from "./month.js";

const GATEWAY = "https://ai-gateway.vercel.sh/v1";

export type Feature = "photo" | "motion" | "text" | "artwork";
export type GroupBy = "feature" | "page" | "person" | "model";

/** This month's AI budget is used up and the owner chose to pause. */
export class BudgetError extends Error {
  readonly status = 403;
}

export interface SpendEntry {
  feature: Exclude<Feature, "motion">;
  what: string;
  model: string;
  pageId?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  costUsd: number | null;
  generationId?: string | null;
  /** From sending the request to having the whole answer. */
  durationMs?: number | null;
}

/** Writes one request to the ledger and returns its id. The AI result is already paid for, so a failed write is logged (null), never thrown. */
export async function recordSpend(e: SpendEntry): Promise<string | null> {
  const id = randomUUID();
  try {
    await q(
      `INSERT INTO ai_spend (id, feature, what, model, page_id, user_id, tokens_in, tokens_out, cost_usd, generation_id, plan_id, duration_ms, workspace_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [id, e.feature, e.what, e.model, e.pageId ?? null, currentUserId(), e.tokensIn ?? null, e.tokensOut ?? null, e.costUsd, e.generationId ?? null, currentPlanId(), e.durationMs ?? null, currentWorkspace()],
    );
    return id;
  } catch (error) {
    console.error("AI spend could not be recorded:", error instanceof Error ? error.message : error);
    return null;
  }
}

const RATED = "('Movie caption', 'Photo caption')";

/** Sets (1-5) or clears (null) the stars of a caption request. Only the person who asked for it, or the owner. False when there is none. */
export async function rateCaption(id: string, rating: number | null, by: { id: string; role: string }): Promise<boolean> {
  const r = await one(`UPDATE ai_spend SET rating = $2 WHERE id = $1 AND workspace_id = $5 AND what IN ${RATED} AND ($3 OR user_id = $4) RETURNING id`, [id, rating, by.role === "owner", by.id, currentWorkspace()]);
  return !!r;
}

/** Average stars and count per text model, across the workspace's Pages. */
export async function textModelRatings(): Promise<Record<string, { average: number; count: number }>> {
  const rows = await q<{ model: string; average: number; count: number }>(
    "SELECT model, avg(rating)::float8 AS average, count(*)::int AS count FROM ai_spend WHERE feature = 'text' AND rating IS NOT NULL AND workspace_id = $1 GROUP BY model",
    [currentWorkspace()],
  );
  return Object.fromEntries(rows.map((r) => [r.model, { average: r.average, count: r.count }]));
}

/** Typical (median) response time and number of timed requests per text model, across the workspace's Pages. */
export async function textModelTimes(): Promise<Record<string, { ms: number; count: number }>> {
  const rows = await q<{ model: string; ms: number; count: number }>(
    `SELECT model, percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS ms, count(*)::int AS count
     FROM ai_spend WHERE feature = 'text' AND duration_ms > 0 AND workspace_id = $1 GROUP BY model`,
    [currentWorkspace()],
  );
  return Object.fromEntries(rows.map((r) => [r.model, { ms: Math.round(r.ms), count: r.count }]));
}

/**
 * Looks up how long text requests took that were made before the app timed them. A request AI Gateway no longer knows
 * is set to 0, so it isn't asked for again; any other failure is tried on the next visit. The newest are left for later,
 * because AI Gateway takes a moment to know a request.
 */
export async function timeUntimed(): Promise<void> {
  const rows = await q<{ id: string; generation_id: string; page_id: string | null }>(
    `SELECT id, generation_id, page_id FROM ai_spend WHERE feature = 'text' AND duration_ms IS NULL AND generation_id IS NOT NULL
     AND created_at BETWEEN now() - interval '30 days' AND now() - interval '10 minutes' AND workspace_id = $1 ORDER BY created_at DESC LIMIT 40`,
    [currentWorkspace()],
  );
  await Promise.all(
    rows.map(async (r) => {
      try {
        const token = await gatewayToken(r.page_id);
        if (!token) return;
        const res = await fetch(`${GATEWAY}/generation?id=${encodeURIComponent(r.generation_id)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(4000) });
        const ms = res.ok ? generationMs(await res.json()) : res.status === 404 ? 0 : null;
        if (ms !== null) await q("UPDATE ai_spend SET duration_ms = $2 WHERE id = $1", [r.id, ms]);
      } catch {
        /* next visit tries again */
      }
    }),
  );
}

const monthTotal = async (month: string, tz: string) =>
  (await one<{ total: number }>(
    `SELECT coalesce(sum(cost), 0)::float8 AS total FROM ai_spend_all
     WHERE at >= ($1::date::timestamp AT TIME ZONE $2) AND at < (($1::date + interval '1 month')::timestamp AT TIME ZONE $2) AND workspace_id = $3`,
    [`${month}-01`, tz, currentWorkspace()],
  ))!.total;

export interface BudgetState {
  level: BudgetLevel;
  budgetUsd: number;
  spentUsd: number;
  warnPct: number;
  whenOver: "pause" | "warn";
}

/** The workspace budget for the current month, across every Page. */
export async function budgetState(): Promise<BudgetState> {
  const s = await getSettings();
  const base = { budgetUsd: s.aiBudgetUsd, warnPct: s.aiBudgetWarnPct, whenOver: s.aiBudgetWhenOver };
  if (s.aiBudgetUsd <= 0) return { ...base, level: "none", spentUsd: 0 };
  const spentUsd = await monthTotal(monthAndDay(new Date(), s.timezone).month, s.timezone);
  return { ...base, spentUsd, level: budgetLevel(spentUsd, s.aiBudgetUsd, s.aiBudgetWarnPct) };
}

/** Call before any paid AI request. Requests already running may still take the month slightly over. */
export async function assertBudget(): Promise<void> {
  const b = await budgetState();
  if (b.level === "over" && b.whenOver === "pause")
    throw new BudgetError(`This month's AI budget of $${b.budgetUsd.toFixed(2)} is used up. AI features are paused until next month, or until the super admin raises it in Settings.`);
}

/** Looks up costs the text replies didn't carry. Quiet on failure: those requests stay listed as having no cost. */
async function priceUnpriced(): Promise<void> {
  const rows = await q<{ id: string; generation_id: string; page_id: string | null }>(
    `SELECT id, generation_id, page_id FROM ai_spend WHERE cost_usd IS NULL AND generation_id IS NOT NULL AND created_at > now() - interval '30 days' AND workspace_id = $1
     ORDER BY created_at DESC LIMIT 20`,
    [currentWorkspace()],
  );
  await Promise.all(
    rows.map(async (r) => {
      try {
        const token = await gatewayToken(r.page_id);
        if (!token) return;
        const res = await fetch(`${GATEWAY}/generation?id=${encodeURIComponent(r.generation_id)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(4000) });
        if (!res.ok) return;
        const cost = generationCost(await res.json());
        if (cost != null) await q("UPDATE ai_spend SET cost_usd = $2 WHERE id = $1", [r.id, cost]);
      } catch {
        /* next visit tries again */
      }
    }),
  );
}

/** Credit left on the AI Gateway account the key belongs to; null when it can't be read. */
async function creditLeft(pageId: string | null): Promise<number | null> {
  try {
    const token = await gatewayToken(pageId);
    if (!token) return null;
    const res = await fetch(`${GATEWAY}/credits`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(4000) });
    return res.ok ? amount(((await res.json()) as { balance?: unknown }).balance) : null;
  } catch {
    return null;
  }
}

const KEY: Record<GroupBy, string> = { feature: "s.feature", page: "coalesce(s.page_id, '')", person: "coalesce(s.user_id::text, '')", model: "s.model" };
const IN_MONTH = `s.at >= ($1::date::timestamp AT TIME ZONE $2) AND s.at < (($1::date + interval '1 month')::timestamp AT TIME ZONE $2) AND ($3::text IS NULL OR s.page_id = $3) AND s.workspace_id = $4`;
const FROM = "FROM ai_spend_all s LEFT JOIN pages p ON p.id = s.page_id LEFT JOIN users u ON u.id = s.user_id";
const PERSON = "coalesce(nullif(u.name, ''), u.email)";
/** Null, not 0, when no request reported tokens. */
const TOKENS = "sum(s.tokens_in)::float8 AS tokens_in, sum(s.tokens_out)::float8 AS tokens_out";

interface TokenSums {
  tokens_in: number | null;
  tokens_out: number | null;
}
const tokens = (r: TokenSums) => (r.tokens_in === null && r.tokens_out === null ? null : { in: r.tokens_in ?? 0, out: r.tokens_out ?? 0 });

export async function spendReport(o: { month?: string; pageId: string | null; by: GroupBy }) {
  const { timezone: tz } = await getSettings();
  const today = monthAndDay(new Date(), tz);
  const month = o.month ?? today.month;
  await priceUnpriced();
  const args = [`${month}-01`, tz, o.pageId, currentWorkspace()];
  const [totals, days, groups, first, budget, creditUsd] = await Promise.all([
    one<{ total: number; requests: number; unpriced: number; untokened: number } & TokenSums>(
      `SELECT coalesce(sum(s.cost), 0)::float8 AS total, count(*)::int AS requests, count(*) FILTER (WHERE s.cost IS NULL)::int AS unpriced,
              count(*) FILTER (WHERE s.tokens_in IS NULL AND s.tokens_out IS NULL)::int AS untokened, ${TOKENS} ${FROM} WHERE ${IN_MONTH}`,
      args,
    ),
    q<{ day: number; feature: Feature; cost: number } & TokenSums>(
      `SELECT extract(day FROM s.at AT TIME ZONE $2)::int AS day, s.feature, coalesce(sum(s.cost), 0)::float8 AS cost, ${TOKENS} ${FROM} WHERE ${IN_MONTH} GROUP BY 1, 2`,
      args,
    ),
    q<{ key: string; label: string | null; n: number; cost: number } & TokenSums>(
      `SELECT ${KEY[o.by]} AS key, max(${{ feature: "s.feature", page: "p.name", person: PERSON, model: "s.model" }[o.by]}) AS label,
              count(*)::int AS n, coalesce(sum(s.cost), 0)::float8 AS cost, ${TOKENS} ${FROM} WHERE ${IN_MONTH} GROUP BY 1 ORDER BY cost DESC, n DESC`,
      args,
    ),
    one<{ month: string | null }>("SELECT to_char(min(at) AT TIME ZONE $1, 'YYYY-MM') AS month FROM ai_spend_all WHERE workspace_id = $2", [tz, currentWorkspace()]),
    budgetState(),
    creditLeft(o.pageId),
  ]);
  const total = totals!.total;
  const byDay = Array.from({ length: month === today.month ? today.day : daysIn(month) }, (_, i) => ({ day: i + 1, photo: 0, motion: 0, text: 0, artwork: 0, tokensIn: 0, tokensOut: 0 }));
  for (const d of days) {
    const slot = byDay[d.day - 1];
    if (!slot) continue;
    slot[d.feature] = d.cost;
    slot.tokensIn += d.tokens_in ?? 0;
    slot.tokensOut += d.tokens_out ?? 0;
  }
  return {
    month,
    currentMonth: today.month,
    firstMonth: first?.month ?? today.month,
    totalUsd: total,
    requests: totals!.requests,
    unpriced: totals!.unpriced,
    tokens: tokens(totals!),
    untokened: totals!.untokened,
    paceUsd: paceUsd(total, month, today),
    days: byDay,
    groups: groups.map((g) => ({ key: g.key, label: g.label, n: g.n, cost: g.cost, sharePct: sharePct(g.cost, total), tokens: tokens(g) })),
    budget,
    creditUsd,
  };
}

/** The requests behind one row of the report, newest first. */
export async function spendRequests(o: { month: string; pageId: string | null; by: GroupBy; key: string }) {
  const { timezone: tz } = await getSettings();
  const LIMIT = 200;
  const rows = await q<{ id: string; feature: Feature; what: string; model: string; page: string | null; person: string | null; cost: number | null; at: Date } & TokenSums>(
    `SELECT s.id, s.feature, s.what, s.model, p.name AS page, ${PERSON} AS person, s.cost, s.at, s.tokens_in, s.tokens_out ${FROM}
     WHERE ${IN_MONTH} AND ${KEY[o.by]} = $5 ORDER BY s.at DESC LIMIT ${LIMIT + 1}`,
    [`${o.month}-01`, tz, o.pageId, currentWorkspace(), o.key],
  );
  return { requests: rows.slice(0, LIMIT).map(({ tokens_in, tokens_out, ...r }) => ({ ...r, at: new Date(r.at).toISOString(), tokens: tokens({ tokens_in, tokens_out }) })), more: rows.length > LIMIT };
}
