import { request, type PhotoPost } from "../api";
import { addDays, parseDay } from "./calendarDays";
import type { ImageModelOption } from "./imageModels";

/** Client for Plan a week: AI drafts photo posts for seven days, reviewed on /calendar/week/:id. */
export interface PlanSetup {
  /** Days in the week that can still take a post. */
  free: number;
  /** The Page has a category, persona or audience for the ideas to fit. */
  hasFacts: boolean;
  /** An earlier plan with drafts still waiting in this week. */
  openPlanId: string | null;
  /** Averages of what this app paid before; missing when nothing was made yet. */
  ideasCostUsd: number | null;
  photoCostsUsd: Record<string, number>;
}
export interface PlanBody {
  start: string;
  tz: string;
  posts: number;
  characterId: string;
  steer: string;
}
/** One idea: an ordinary draft, with its photo setup in words. */
export type PlanPost = PhotoPost & { setup: string };
export interface WeekPlan {
  id: string;
  pageId: string;
  /** First day, YYYY-MM-DD. */
  start: string;
  /** Everything the plan cost so far; null when no cost was reported. */
  costUsd: number | null;
  photoCostsUsd: Record<string, number>;
  posts: PlanPost[];
}

const page = (id: string) => `/api/pages/${encodeURIComponent(id)}/week-plans`;
export const weekPlanApi = {
  setup: (pageId: string, start: string, tz: string, signal?: AbortSignal) => request<PlanSetup>("GET", `${page(pageId)}/setup?${new URLSearchParams({ start, tz })}`, undefined, signal),
  prompt: (pageId: string, body: PlanBody, signal?: AbortSignal) => request<{ prompt: string }>("POST", `${page(pageId)}/prompt`, body, signal),
  draft: (pageId: string, body: PlanBody, signal?: AbortSignal) => request<{ id: string }>("POST", page(pageId), body, signal),
  read: (id: string) => request<{ plan: WeekPlan }>("GET", `/api/week-plans/${encodeURIComponent(id)}`),
  changeIdea: (postId: string, signal?: AbortSignal) => request<{ post: PhotoPost }>("POST", `/api/photo-posts/${encodeURIComponent(postId)}/idea`, {}, signal),
};

/** "22 – 28 December", in the person's own date style. */
export function weekLabel(start: string, month: "short" | "long" = "short") {
  const a = parseDay(start);
  return a ? new Intl.DateTimeFormat(undefined, { day: "numeric", month }).formatRange(a, addDays(a, 6)) : "";
}

/** The model for a plan's photos: the workspace default, or the first that can be given the character's photos when it can't. */
export const planModel = (models: ImageModelOption[], defaultId: string) => {
  const first = models.find((m) => m.id === defaultId) ?? models[0];
  return first?.references ? first : (models.find((m) => m.references) ?? first);
};

/** "about 15¢", for estimates only; real costs are shown exactly. */
export const about = (usd: number) => (usd >= 1 ? `about $${usd.toFixed(2)}` : `about ${Math.max(1, Math.round(usd * 100))}¢`);
