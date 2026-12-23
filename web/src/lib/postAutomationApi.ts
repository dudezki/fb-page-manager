import { request } from "../api";
import type { Paused } from "./automationApi";

/** Post automation: Plan a week, once a week by itself. Mirrors server/src/plan/postAutomation.ts. */
export interface PostAutomationSettings {
  enabled: boolean;
  /** 0 is Sunday. The day and hour are in the Page's time zone. */
  weekday: number;
  hour: number;
  posts: number;
  characterId: string | null;
  steer: string;
}
/** Its line in the Automation list, without the counts. */
interface State {
  enabled: boolean;
  weekday: number;
  hour: number;
  paused: Paused | null;
  running: boolean;
  /** Why it can't plan, or why its last run didn't. */
  problem: string | null;
  lastRunAt: string | null;
}
export interface PostLine extends State {
  /** Drafts it left that nobody has scheduled yet. */
  waiting: number;
  monthCostUsd: number | null;
}
export interface PostAutomation extends State {
  settings: PostAutomationSettings;
  timezone: string;
  hasFacts: boolean;
  open: { planId: string; drafts: number } | null;
  ideasCostUsd: number | null;
}

const at = (pageId: string, path = "") => `/api/pages/${encodeURIComponent(pageId)}/post-automation${path}`;
export const postAutomationApi = {
  get: (pageId: string) => request<PostAutomation>("GET", at(pageId)),
  save: (pageId: string, s: PostAutomationSettings) => request<PostAutomation>("PUT", at(pageId), s),
  runNow: (pageId: string, s: Pick<PostAutomationSettings, "posts" | "characterId" | "steer">, signal: AbortSignal) => request<{ planId: string }>("POST", at(pageId, "/run"), s, signal),
  pause: (pageId: string) => request<PostAutomation>("POST", at(pageId, "/pause"), {}),
  resume: (pageId: string) => request<PostAutomation>("POST", at(pageId, "/resume"), {}),
};

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** "6 PM", or "6:00 PM" in a list of times. */
export const hourLabel = (h: number, minutes = false) => `${h % 12 || 12}${minutes ? ":00" : ""} ${h < 12 ? "AM" : "PM"}`;
export const scheduleLine = (s: { weekday: number; hour: number }) => `${WEEKDAYS[s.weekday]}s, ${hourLabel(s.hour)}`;
