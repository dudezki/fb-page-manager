// Pure shaping, kept apart from the database so it can be tested without configuration.

/** One person's uploads across all Pages in the window, as counted by the database. */
export interface ContributorRow {
  id: string;
  name: string;
  role: "owner" | "contributor";
  published: number;
  scheduled: number;
  waiting: number;
  failed: number;
  /** Posted, then deleted or taken down on Facebook. */
  removed: number;
  /** Total views of their published movies that Facebook has reported views for. */
  views: number | null;
  /** How many of their published movies have a view count. */
  movies_with_views: number;
  /** Cost of the AI artwork they generated in the window. The database returns numerics as text. */
  spend_usd: string | number | null;
}

export interface ContributorStat {
  id: string;
  name: string;
  role: "owner" | "contributor";
  uploads: number;
  published: number;
  scheduled: number;
  waiting: number;
  failed: number;
  removed: number;
  views: number | null;
  viewsPerMovie: number | null;
  /** US dollars spent on AI artwork in the window; 0 when none. */
  spendUsd: number;
}

/** Totals and the per-movie average; most uploads first, then by name. */
export function shapeContributors(rows: ContributorRow[]): ContributorStat[] {
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      uploads: r.published + r.scheduled + r.waiting + r.failed + r.removed,
      published: r.published,
      scheduled: r.scheduled,
      waiting: r.waiting,
      failed: r.failed,
      removed: r.removed,
      views: r.movies_with_views ? r.views : null,
      viewsPerMovie: r.movies_with_views && r.views !== null ? r.views / r.movies_with_views : null,
      spendUsd: Number(r.spend_usd ?? 0) || 0,
    }))
    .sort((a, b) => b.uploads - a.uploads || a.name.localeCompare(b.name));
}
