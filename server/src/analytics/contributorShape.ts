// Pure shaping, kept apart from the database so it can be tested without configuration.

/** One contributor's uploads for a Page in the window, as counted by the database. */
export interface ContributorRow {
  id: string;
  name: string;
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
}

export interface ContributorStat {
  id: string;
  name: string;
  uploads: number;
  published: number;
  scheduled: number;
  waiting: number;
  failed: number;
  removed: number;
  views: number | null;
  viewsPerMovie: number | null;
}

/** Totals and the per-movie average; most uploads first, then by name. */
export function shapeContributors(rows: ContributorRow[]): ContributorStat[] {
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      uploads: r.published + r.scheduled + r.waiting + r.failed + r.removed,
      published: r.published,
      scheduled: r.scheduled,
      waiting: r.waiting,
      failed: r.failed,
      removed: r.removed,
      views: r.movies_with_views ? r.views : null,
      viewsPerMovie: r.movies_with_views && r.views !== null ? r.views / r.movies_with_views : null,
    }))
    .sort((a, b) => b.uploads - a.uploads || a.name.localeCompare(b.name));
}
