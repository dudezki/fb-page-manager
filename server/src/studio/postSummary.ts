/** Pure helpers for the Posts list summary (kept apart from photoPosts.ts so tests need no database). */

/** What went into a post, for the Posts list: who and what made it, and what its images cost. */
export interface PostSummary {
  characterName: string | null;
  byName: string | null;
  /** The chosen image's model; null when there's no image or it was uploaded. */
  model: string | null;
  uploaded: boolean;
  /** AI images made for the post, kept or not, and what each model made. */
  imagesMade: number;
  /** Sum of the reported costs; null when no AI image reported one. */
  costUsd: number | null;
  models: { model: string; count: number; costUsd: number | null }[];
}
export interface MadeGroup {
  model: string | null;
  source: string;
  n: number;
  cost: number | null;
}

/** Folds the per-model groups of a post's images into its summary. Uploads cost nothing and aren't "made". */
export function summarize(made: MadeGroup[], chosen: { model: string | null; source: string | null }, names: { character: string | null; by: string | null }): PostSummary {
  const ai = made.filter((m) => m.source === "ai");
  const byModel = new Map<string, { model: string; count: number; costUsd: number | null }>();
  for (const m of ai) {
    const key = m.model ?? "unknown";
    const g = byModel.get(key) ?? { model: key, count: 0, costUsd: null };
    g.count += m.n;
    if (m.cost != null) g.costUsd = (g.costUsd ?? 0) + m.cost;
    byModel.set(key, g);
  }
  const models = [...byModel.values()].sort((a, b) => b.count - a.count);
  const costs = models.filter((m) => m.costUsd != null);
  return {
    characterName: names.character,
    byName: names.by,
    model: chosen.source === "ai" ? chosen.model : null,
    uploaded: chosen.source === "upload",
    imagesMade: models.reduce((n, m) => n + m.count, 0),
    costUsd: costs.length ? costs.reduce((s, m) => s + m.costUsd!, 0) : null,
    models,
  };
}
