import { request } from "../api";

/**
 * Client for a Page's own data: profile texts, AI suggestions, content plan and the signals behind them. Home's
 * Content plan and Audience tabs and the Profile section of the Page's settings show it (composables/usePageData.ts).
 */

export type PageDataField = "bio" | "persona" | "audience";

export interface FacebookProfile {
  about: string;
  category: string | null;
  emails: string[];
  phone: string | null;
  website: string | null;
  link: string;
}

export interface PageDataSuggestion {
  id: string;
  field: PageDataField;
  current: string;
  proposed: string;
  why: string;
  provider: string;
  createdAt: string;
}

export interface PageIdea {
  id: string;
  title: string;
  description: string;
  pillar: string | null;
  format: string;
  suggestedTime: string | null;
  why: string;
  provider: string;
  createdAt: string;
}

export interface PagePlan {
  pillars: { name: string; share: number | null }[];
  provider: string;
  postCount: number;
  generatedAt: string;
}

export interface PageSignals {
  followers: { value: number; asOf: string; change28: number | null } | null;
  newFollows28: number | null;
  reach28: number | null;
  reachChange: number | null;
  engagementRate28: number | null;
  bestTime: { label: string; lift: number; posts: number } | null;
  bestPosts: { name: string; format: string; views: number | null; engagements: number | null; permalink: string | null; thumbnailUrl: string | null }[];
  byFormat: { format: string; posts: number; medianViews: number | null; medianEngagements: number | null }[];
  byLength: { length: string; posts: number; medianViews: number | null }[];
  bestSlots: { label: string; posts: number; lift: number | null }[];
  rhythm: string | null;
  postCount: number;
  minPosts: number;
  insightsTo: string | null;
  timezone: string;
}

export interface PageData {
  profile: FacebookProfile | null;
  profileError: string | null;
  readAt: string | null;
  notes: { persona: string; audience: string };
  signals: PageSignals;
  suggestions: PageDataSuggestion[];
  plan: PagePlan | null;
  ideas: PageIdea[];
  limits: { bio: number; persona: number; audience: number };
}

const enc = encodeURIComponent;

export const pageDataApi = {
  get: (pageId: string) => request<PageData>("GET", `/api/pages/${enc(pageId)}/page-data`),
  saveNotes: (pageId: string, patch: Partial<PageData["notes"]>) =>
    request<{ notes: PageData["notes"] }>("PATCH", `/api/pages/${enc(pageId)}/page-data/notes`, patch),
  saveBio: (pageId: string, about: string) => request<{ about: string }>("POST", `/api/pages/${enc(pageId)}/page-data/bio`, { about }),
  suggest: (pageId: string, signal?: AbortSignal) =>
    request<{ provider: string; suggestions: PageDataSuggestion[]; plan: PagePlan | null; ideas: PageIdea[] }>(
      "POST",
      `/api/pages/${enc(pageId)}/page-data/suggest`,
      {},
      signal,
    ),
  moreIdeas: (pageId: string, signal?: AbortSignal) =>
    request<{ provider: string; added: number; ideas: PageIdea[] }>("POST", `/api/pages/${enc(pageId)}/page-data/ideas`, {}, signal),
  setSuggestion: (id: string, status: "used" | "dismissed") => request<{ ok: true }>("PATCH", `/api/page-data/suggestions/${enc(id)}`, { status }),
  setIdea: (id: string, status: "used" | "dismissed", postId?: string) =>
    request<{ ok: true }>("PATCH", `/api/page-data/ideas/${enc(id)}`, postId ? { status, postId } : { status }),
};
