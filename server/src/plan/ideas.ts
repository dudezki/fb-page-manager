import { z } from "zod";
import { zonedParts, zonedToUtc } from "../analytics/time.js";
import { ENVIRONMENTS, MOOD_PRESETS, OUTFIT_COLOURS, PLACE_PRESETS, SHOT_PRESETS } from "../studio/presets.js";

/** The parts of Plan a week that need no database: days, choosing times, and checking what the AI answered. */

export const PLAN_DAYS = 7;
const pad = (n: number) => String(n).padStart(2, "0");

/** The days of a week starting on `start` (YYYY-MM-DD) in the person's time zone: seven starts and the end. */
export function weekBounds(start: string, tz: string) {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  const edges = Array.from({ length: PLAN_DAYS + 1 }, (_, i) => zonedToUtc(y, m, d + i, 0, tz));
  return { from: edges[0]!, to: edges[PLAN_DAYS]! };
}
export const dayIn = (at: Date, tz: string) => {
  const p = zonedParts(at, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};
export const isDate = (s: string) => {
  const t = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(t.getTime()) && t.toISOString().startsWith(s);
};

/** One time per free day: the best one on it. `tz` decides the day; the times come scored. */
export function freeTimes(times: { at: Date; value: number }[], taken: Date[], tz: string) {
  const busy = new Set(taken.map((t) => dayIn(t, tz)));
  const days = new Map<string, { at: Date; value: number }>();
  for (const t of times) {
    const day = dayIn(t.at, tz);
    if (!busy.has(day) && t.value > (days.get(day)?.value ?? -Infinity)) days.set(day, t);
  }
  return [...days.values()].sort((a, b) => +a.at - +b.at);
}
/** The `n` best of them, in date order. */
export const pickTimes = (free: { at: Date; value: number }[], n: number) =>
  [...free]
    .sort((a, b) => b.value - a.value || +a.at - +b.at)
    .slice(0, n)
    .map((t) => t.at)
    .sort((a, b) => +a - +b);

export const slotLabel = (at: Date, tz: string) =>
  at.toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });

// ---- What the AI answers -----------------------------------------------------------------------

export const IDEA_LIMITS = { title: 60, scene: 600, steer: 500 } as const;

/** Ids are plain text here and checked in cleanIdea: one wrong id shouldn't cost the whole answer. */
const Idea = z.object({
  slot: z.number().int().describe("The number of the time this idea is for."),
  title: z.string().describe("The idea in 2 to 5 words, e.g. 'Rooftop golden hour'."),
  scene: z.string().describe("What the photo shows, for an image model: pose, action, props, light. 1 to 3 sentences. No clothes, place or framing: those are picked below."),
  shot: z.string().describe("One shot id."),
  mood: z.string().describe("One mood id, or empty."),
  place: z.string().describe("One place id, or empty when none fits (then describe the place in the scene)."),
  environment: z.string().describe("One environment id, or empty."),
  outfit: z.string().describe("One outfit id."),
  colour: z.string().describe("One colour id for the outfit, or empty to leave it as described."),
  caption: z.string().describe("The caption without hashtags."),
  hashtags: z.array(z.string()).describe("3 to 6 hashtags, each starting with #."),
});
export const WeekIdeas = z.object({ ideas: z.array(Idea).describe("One idea per numbered time.") });

export interface PlanIdea {
  title: string;
  prompt: string;
  shot: string | null;
  mood: string | null;
  place: string | null;
  environment: string | null;
  outfit: string | null;
  outfitColour: string | null;
  caption: string;
  hashtags: string[];
}

const known = (id: string, list: readonly { id: string }[]) => list.find((x) => x.id === id.trim().toLowerCase())?.id ?? null;

/** Keeps only picks that exist, so the draft opens in the editor as if a person had picked them. Null when there is no photo to make. */
export function cleanIdea(raw: z.infer<typeof Idea>, outfits: { id: string; colours: boolean }[]): PlanIdea | null {
  const title = raw.title.replace(/\s+/g, " ").trim().slice(0, IDEA_LIMITS.title);
  const prompt = raw.scene.trim().slice(0, IDEA_LIMITS.scene);
  const caption = raw.caption.trim();
  if (!title || prompt.length < 3 || !caption) return null;
  const outfit = outfits.find((o) => o.id === raw.outfit.trim());
  const place = known(raw.place, PLACE_PRESETS);
  return {
    title,
    prompt,
    shot: known(raw.shot, SHOT_PRESETS),
    mood: known(raw.mood, MOOD_PRESETS),
    place,
    environment: place ? known(raw.environment, ENVIRONMENTS) : null,
    outfit: outfit?.id ?? null,
    outfitColour: outfit?.colours ? known(raw.colour, OUTFIT_COLOURS) : null,
    caption,
    hashtags: raw.hashtags,
  };
}

/** The answer matched to its times: the first usable idea for each, at most one a time. */
export function bySlot(ideas: z.infer<typeof Idea>[], slots: number, outfits: { id: string; colours: boolean }[]) {
  const out = new Map<number, PlanIdea>();
  for (const raw of ideas) {
    if (raw.slot < 1 || raw.slot > slots || out.has(raw.slot)) continue;
    const idea = cleanIdea(raw, outfits);
    if (idea) out.set(raw.slot, idea);
  }
  return out;
}

// ---- Repeats -----------------------------------------------------------------------------------

/** A post the new ideas are compared with. `at` is null for a draft without a time. */
export interface OtherPost {
  at: Date | null;
  title: string;
  outfit: string | null;
  place: string | null;
}
/** An outfit or place may return on the same day or the day next to it; otherwise not within this many days. */
export const REPEAT_DAYS = 7;

const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter((w) => !["a", "an", "the", "and", "of", "at", "in", "on", "by", "with", "my"].includes(w)) ?? []);
/** Titles that share most of their words are the same idea. Reworded ones are left to the AI, which reads the captions. */
export function sameIdea(a: string, b: string) {
  const [x, y] = [words(a), words(b)];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared > 0 && shared / (x.size + y.size - shared) >= 0.6;
}
const daysApart = (a: Date, b: Date, tz: string) => Math.abs(Date.parse(dayIn(a, tz)) - Date.parse(dayIn(b, tz))) / 86_400_000;

/** What each idea repeats, from posts that exist or from an earlier idea in the same answer. Ideas that repeat nothing are left out. */
export function repeats(ideas: Map<number, PlanIdea>, slots: Date[], others: OtherPost[], tz: string) {
  const seen = [...others];
  const out = new Map<number, { idea: boolean; outfit: boolean; place: boolean }>();
  for (const [slot, i] of [...ideas].sort((a, b) => a[0] - b[0])) {
    const at = slots[slot - 1]!;
    const far = seen.filter((o) => {
      const d = o.at ? daysApart(o.at, at, tz) : 0;
      return d > 1 && d <= REPEAT_DAYS;
    });
    const r = {
      idea: seen.some((o) => sameIdea(o.title, i.title)),
      outfit: !!i.outfit && far.some((o) => o.outfit === i.outfit),
      place: !!i.place && far.some((o) => o.place === i.place),
    };
    if (r.idea || r.outfit || r.place) out.set(slot, r);
    seen.push({ at, title: i.title, outfit: i.outfit, place: i.place });
  }
  return out;
}

const label = (id: string | null, list: readonly { id: string; label: string }[]) => (id ? (list.find((x) => x.id === id)?.label ?? null) : null);

/** "Waist up · Linen set, cream · Rooftop bar · Golden hour" */
export function setupLine(p: { shot: string | null; mood: string | null; place: string | null; environment: string | null; outfitColour: string | null }, outfitName: string | null) {
  const colour = label(p.outfitColour, OUTFIT_COLOURS)?.toLowerCase();
  return [
    label(p.shot, SHOT_PRESETS),
    outfitName && (colour ? `${outfitName}, ${colour}` : outfitName),
    label(p.place, PLACE_PRESETS),
    label(p.environment, ENVIRONMENTS) ?? label(p.mood, MOOD_PRESETS),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "id = Label" lists the AI picks from. */
export const catalogText = (outfits: { id: string; name: string }[]) => {
  const list = (name: string, items: { id: string; label: string }[]) => `${name}: ${items.map((i) => `${i.id} = ${i.label}`).join("; ")}`;
  return [
    list("Shots", SHOT_PRESETS),
    list("Moods", MOOD_PRESETS),
    list("Places", PLACE_PRESETS),
    list("Environments", ENVIRONMENTS),
    list("Outfits", outfits.map((o) => ({ id: o.id, label: o.name }))),
    list("Outfit colours", OUTFIT_COLOURS),
  ].join("\n");
};
