import { request } from "../api";

/** AI spend: what the app's own AI requests cost. Super admin only. */
export type SpendFeature = "photo" | "motion" | "text" | "artwork";
export type SpendGroupBy = "feature" | "page" | "person" | "model";

export interface SpendBudget {
  level: "none" | "ok" | "warn" | "over";
  budgetUsd: number;
  spentUsd: number;
  warnPct: number;
  whenOver: "pause" | "warn";
}
/** What the AI read (in) and wrote (out). Null where no provider reported any. */
export interface SpendTokens {
  in: number;
  out: number;
}
export type SpendDay = { day: number; tokensIn: number; tokensOut: number } & Record<SpendFeature, number>;
export interface SpendGroup {
  key: string;
  label: string | null;
  n: number;
  cost: number;
  sharePct: number;
  tokens: SpendTokens | null;
}
export interface SpendReport {
  month: string;
  currentMonth: string;
  firstMonth: string;
  totalUsd: number;
  requests: number;
  /** Requests whose provider reported no cost; they count as $0. */
  unpriced: number;
  tokens: SpendTokens | null;
  /** Requests whose provider reported no tokens. */
  untokened: number;
  paceUsd: number | null;
  days: SpendDay[];
  groups: SpendGroup[];
  budget: SpendBudget;
  /** Credit left on the AI Gateway account; null when it can't be read. */
  creditUsd: number | null;
}
export interface SpendRequest {
  id: string;
  feature: SpendFeature;
  what: string;
  model: string;
  page: string | null;
  person: string | null;
  cost: number | null;
  tokens: SpendTokens | null;
  at: string;
}

const qs = (o: Record<string, string | null>) => new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => e[1] !== null)).toString();

export const spendApi = {
  report: (o: { month: string | null; pageId: string | null; by: SpendGroupBy }, signal?: AbortSignal) => request<SpendReport>("GET", `/api/spend?${qs(o)}`, undefined, signal),
  requests: (o: { month: string; pageId: string | null; by: SpendGroupBy; key: string }, signal?: AbortSignal) =>
    request<{ requests: SpendRequest[]; more: boolean }>("GET", `/api/spend/requests?${qs(o)}`, undefined, signal),
  budget: () => request<SpendBudget>("GET", "/api/spend/budget"),
};
