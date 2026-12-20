import type { strategyFacts } from "../analytics/stats.js";
import type { PageSettings } from "../pageSettingsSchema.js";

type Facts = Awaited<ReturnType<typeof strategyFacts>>;
export interface Evidence {
  label: string;
  value: string;
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const views = (n: number | null) => (n === null ? "no data" : compact.format(n));
const day = (iso: string | Date, tz: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: tz });

/**
 * What the draft was based on, shown to the owner beside it. Built from the same numbers the AI
 * receives, never from the AI's reply, so the list cannot contain an invented figure.
 */
export function draftEvidence(s: PageSettings, facts: Facts | null): Evidence[] {
  const out: Evidence[] = [];
  if (s.category) out.push({ label: "Category", value: s.category });
  const voice = s.aiRole === "persona" ? "speaking in first person" : "narrator or studio voice";
  out.push({ label: "Persona and role", value: s.persona ? `${s.persona.length > 90 ? `${s.persona.slice(0, 90).trimEnd()}…` : s.persona} (${voice})` : `No persona written, ${voice}` });
  if (s.audience) out.push({ label: "Audience", value: s.audience });
  if (!facts) {
    out.push({ label: "Post history", value: "Not used for this draft" });
    return out;
  }
  const { from, to } = facts.period;
  out.push({
    label: "Post history",
    value: `${facts.postCount} posts with insights${from && to ? `, ${day(from, facts.timezone)} to ${day(to, facts.timezone)}` : ""}`,
  });

  const name = (g: string) => (g === "reel" ? "Reels" : "videos");
  const [a, b] = [...facts.byFormat].sort((x, y) => (y.medianViews ?? 0) - (x.medianViews ?? 0));
  if (a && b) out.push({ label: "Format", value: `${name(a.group)}: median ${views(a.medianViews)} views vs ${views(b.medianViews)} for ${name(b.group)} (${a.posts} vs ${b.posts} posts)` });
  else if (a) out.push({ label: "Format", value: `All ${a.posts} posts are ${name(a.group)}, median ${views(a.medianViews)} views` });

  const lengths = facts.byLength.filter((g) => g.posts >= 2).sort((x, y) => (y.medianViews ?? 0) - (x.medianViews ?? 0));
  if (lengths.length > 1) out.push({ label: "Length", value: `${lengths[0]!.group} leads: median ${views(lengths[0]!.medianViews)} views (${lengths[0]!.posts} posts)` });

  const top = facts.topPosts;
  const questions = top.filter((p) => p.firstLine.includes("?")).length;
  if (top.length >= 3) out.push({ label: "Opening lines", value: `${questions} of the ${top.length} most-viewed posts open with a question` });

  const counts = new Map<string, number>();
  for (const p of top) for (const h of new Set(p.hashtags)) counts.set(h, (counts.get(h) ?? 0) + 1);
  const tags = [...counts].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([h]) => h);
  if (tags.length) out.push({ label: "Hashtags on top posts", value: tags.join(" ") });
  return out;
}
