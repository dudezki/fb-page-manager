import { z } from "zod";
import { getProvider } from "../ai/providers.js";
import { one, q } from "../db.js";
import { getPageSettings } from "../pageSettings.js";
import { MIN_POSTS_FOR_STRATEGY, strategyFacts } from "./stats.js";

const StrategyItem = z.object({
  title: z.string().describe("Imperative recommendation, max 70 characters."),
  detail: z.string().describe("One or two sentences on what to do next week."),
  evidence: z.string().describe("The specific numbers from the facts that support this, e.g. 'Reels: median 4.1K views vs 1.3K for videos (14 vs 6 posts)'."),
  confidence: z.enum(["high", "medium", "low"]).describe("high only with 8+ posts behind the comparison."),
  action: z.enum(["schedule", "format", "caption", "length", "frequency", "other"]),
});
const StrategyResult = z.object({ items: z.array(StrategyItem) });
export type StrategyItem = z.infer<typeof StrategyItem>;

const SYSTEM = `You are a social media strategist for a Facebook Page that posts short AI-generated fantasy films.
You receive facts computed from the Page's own post history. Recommend what to do in the coming week.

Rules:
- Give 3 or 4 recommendations, most impactful first.
- Every recommendation must cite numbers that appear in the facts. Never invent numbers, trends or benchmarks.
- If a comparison rests on fewer than 4 posts per side, say so and mark confidence low.
- Prefer concrete, testable actions (post Reels at 18–21h on Thursday; keep length under 60 s; open with a question).
- Do not recommend engagement bait (tag a friend, comment YES), buying ads, or anything outside posting decisions.
- Write plainly for a busy operator. No preamble.`;

export interface Strategy {
  pageId: string;
  generatedAt: string;
  provider: string;
  postCount: number;
  periodFrom: string | null;
  periodTo: string | null;
  items: StrategyItem[];
}

export async function getStrategy(pageId: string): Promise<Strategy | null> {
  const r = await one<Record<string, unknown>>("SELECT * FROM strategies WHERE page_id = $1", [pageId]);
  if (!r) return null;
  const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);
  return {
    pageId: r.page_id as string,
    generatedAt: iso(r.generated_at)!,
    provider: r.provider as string,
    postCount: r.post_count as number,
    periodFrom: iso(r.period_from),
    periodTo: iso(r.period_to),
    items: r.items as StrategyItem[],
  };
}

export class NotEnoughHistory extends Error {}

export async function generateStrategy(pageId: string, pageName: string, tz: string): Promise<Strategy> {
  const facts = await strategyFacts(pageId, tz);
  if (facts.postCount < MIN_POSTS_FOR_STRATEGY) {
    throw new NotEnoughHistory(`Needs ${MIN_POSTS_FOR_STRATEGY} posts with insights; this Page has ${facts.postCount}.`);
  }
  // A Page that picked its own AI uses it for everything written about that Page.
  const provider = await getProvider("Home strategy", await getPageSettings(pageId), pageId);
  const result = await provider.generateJson({
    system: SYSTEM,
    prompt: `Page: ${pageName}\nFacts (JSON, times are local to ${facts.timezone}):\n${JSON.stringify(facts, null, 1)}`,
    schema: StrategyResult,
    effort: "medium",
  });
  const strategy: Strategy = {
    pageId,
    generatedAt: new Date().toISOString(),
    provider: provider.label,
    postCount: facts.postCount,
    periodFrom: facts.period.from,
    periodTo: facts.period.to,
    items: result.items.slice(0, 4),
  };
  await q(
    `INSERT INTO strategies (page_id, generated_at, provider, post_count, period_from, period_to, items) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (page_id) DO UPDATE SET generated_at = excluded.generated_at, provider = excluded.provider, post_count = excluded.post_count,
       period_from = excluded.period_from, period_to = excluded.period_to, items = excluded.items`,
    [pageId, strategy.generatedAt, strategy.provider, strategy.postCount, strategy.periodFrom, strategy.periodTo, JSON.stringify(strategy.items)],
  );
  return strategy;
}
