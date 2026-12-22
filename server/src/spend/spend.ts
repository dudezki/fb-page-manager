import { randomUUID } from "node:crypto";
import { gatewayToken } from "../ai/gatewayKey.js";
import { one, q } from "../db.js";
import { getSettings } from "../settings.js";
import { currentPlanId, currentUserId } from "./context.js";
import { amount, generationCost } from "./cost.js";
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
}

/** Writes one request to the ledger. The AI result is already paid for, so a failed write is logged, never thrown. */
export async function recordSpend(e: SpendEntry): Promise<void> {
  try {
    await q(
      `INSERT INTO ai_spend (id, feature, what, model, page_id, user_id, tokens_in, tokens_out, cost_usd, generation_id, plan_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [randomUUID(), e.feature, e.what, e.model, e.pageId ?? null, currentUserId(), e.tokensIn ?? null, e.tokensOut ?? null, e.costUsd, e.generationId ?? null, currentPlanId()],
    );
  } catch (error) {
    console.error("AI spend could not be recorded:", error instanceof Error ? error.message : error);
  }
}

const monthTotal = async (month: string, tz: string) =>
  (await one<{ total: number }>(
    `SELECT coalesce(sum(cost), 0)::float8 AS total FROM ai_spend_all
     WHERE at >= ($1::date::timestamp AT TIME ZONE $2) AND at < (($1::date + interval '1 month')::timestamp AT TIME ZONE $2)`,
    [`${month}-01`, tz],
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
    `SELECT id, generation_id, page_id FROM ai_spend WHERE cost_usd IS NULL AND generation_id IS NOT NULL AND created_at > now() - interval '30 days'
     ORDER BY created_at DESC LIMIT 20`,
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
const IN_MONTH = `s.at >= ($1::date::timestamp AT TIME ZONE $2) AND s.at < (($1::date + interval '1 month')::timestamp AT TIME ZONE $2) AND ($3::text IS NULL OR s.page_id = $3)`;
const FROM = "FROM ai_spend_all s LEFT JOIN pages p ON p.id = s.page_id LEFT JOIN users u ON u.id = s.user_id";
const PERSON = "coalesce(nullif(u.name, ''), u.email)";

export async function spendReport(o: { month?: string; pageId: string | null; by: GroupBy }) {
  const { timezone: tz } = await getSettings();
  const today = monthAndDay(new Date(), tz);
  const month = o.month ?? today.month;
  await priceUnpriced();
  const args = [`${month}-01`, tz, o.pageId];
  const [totals, days, groups, first, budget, creditUsd] = await Promise.all([
    one<{ total: number; requests: number; unpriced: number }>(
      `SELECT coalesce(sum(s.cost), 0)::float8 AS total, count(*)::int AS requests, count(*) FILTER (WHERE s.cost IS NULL)::int AS unpriced ${FROM} WHERE ${IN_MONTH}`,
      args,
    ),
    q<{ day: number; feature: Feature; cost: number }>(
      `SELECT extract(day FROM s.at AT TIME ZONE $2)::int AS day, s.feature, coalesce(sum(s.cost), 0)::float8 AS cost ${FROM} WHERE ${IN_MONTH} GROUP BY 1, 2`,
      args,
    ),
    q<{ key: string; label: string | null; n: number; cost: number }>(
      `SELECT ${KEY[o.by]} AS key, max(${{ feature: "s.feature", page: "p.name", person: PERSON, model: "s.model" }[o.by]}) AS label,
              count(*)::int AS n, coalesce(sum(s.cost), 0)::float8 AS cost ${FROM} WHERE ${IN_MONTH} GROUP BY 1 ORDER BY cost DESC, n DESC`,
      args,
    ),
    one<{ month: string | null }>("SELECT to_char(min(at) AT TIME ZONE $1, 'YYYY-MM') AS month FROM ai_spend_all", [tz]),
    budgetState(),
    creditLeft(o.pageId),
  ]);
  const total = totals!.total;
  const byDay = Array.from({ length: month === today.month ? today.day : daysIn(month) }, (_, i) => ({ day: i + 1, photo: 0, motion: 0, text: 0, artwork: 0 }));
  for (const d of days) {
    const slot = byDay[d.day - 1];
    if (slot) slot[d.feature] = d.cost;
  }
  return {
    month,
    currentMonth: today.month,
    firstMonth: first?.month ?? today.month,
    totalUsd: total,
    requests: totals!.requests,
    unpriced: totals!.unpriced,
    paceUsd: paceUsd(total, month, today),
    days: byDay,
    groups: groups.map((g) => ({ ...g, sharePct: sharePct(g.cost, total) })),
    budget,
    creditUsd,
  };
}

/** The requests behind one row of the report, newest first. */
export async function spendRequests(o: { month: string; pageId: string | null; by: GroupBy; key: string }) {
  const { timezone: tz } = await getSettings();
  const LIMIT = 200;
  const rows = await q<{ id: string; feature: Feature; what: string; model: string; page: string | null; person: string | null; cost: number | null; at: Date }>(
    `SELECT s.id, s.feature, s.what, s.model, p.name AS page, ${PERSON} AS person, s.cost, s.at ${FROM}
     WHERE ${IN_MONTH} AND ${KEY[o.by]} = $4 ORDER BY s.at DESC LIMIT ${LIMIT + 1}`,
    [`${o.month}-01`, tz, o.pageId, o.key],
  );
  return { requests: rows.slice(0, LIMIT).map((r) => ({ ...r, at: new Date(r.at).toISOString() })), more: rows.length > LIMIT };
}
