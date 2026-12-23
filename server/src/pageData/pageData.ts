import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getProvider } from "../ai/providers.js";
import { NotEnoughHistory } from "../analytics/strategy.js";
import { MIN_POSTS_FOR_STRATEGY, postsFor, strategyFacts } from "../analytics/stats.js";
import { one, q } from "../db.js";
import { currentWorkspace, pageInWorkspace } from "../workspace.js";
import { GraphError, graphGet, graphPost } from "../facebook/graph.js";
import { getPageToken } from "../facebook/pages.js";
import { getPageSettings } from "../pageSettings.js";
import {
  bestPosts,
  cleanProposal,
  engagementRate,
  FIELDS,
  followerTrend,
  friendlySlot,
  LIMITS,
  oneOf,
  pillarShares,
  postName,
  rhythmLine,
  type Field,
} from "./facts.js";

/**
 * Page data: the Page's public profile (read from Facebook), the AI-only notes kept in Page settings, AI suggestions
 * for both, and a content plan (pillars and post ideas). Every number shown or given to the AI is computed from
 * stored insights; the AI only writes words. Nothing here posts or publishes on its own.
 */

export class PageDataError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const IDEA_FORMATS = ["photo", "photo + question", "reel"] as const;
/** Fewer posts than this (videos with insights plus posted photos) is too little for the AI to learn from. */
export const MIN_POSTS_FOR_SUGGESTIONS = 3;
const MAX_OPEN_IDEAS = 30;

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);

// ---- Facebook profile --------------------------------------------------------------------------

export interface FacebookProfile {
  about: string;
  category: string | null;
  emails: string[];
  phone: string | null;
  website: string | null;
  link: string;
}

async function tokenFor(pageId: string) {
  const token = await getPageToken(pageId);
  if (!token) throw new PageDataError("This Page isn't connected. Add its token in Settings.", 409);
  return token;
}

/** Facebook's public profile fields. Errors come back as one line the owner can act on. */
export async function readProfile(pageId: string): Promise<{ profile: FacebookProfile | null; error: string | null }> {
  const token = await getPageToken(pageId);
  if (!token) return { profile: null, error: "This Page isn't connected. Add its token in Settings." };
  try {
    const r = await graphGet<{ about?: string; category?: string; emails?: string[]; phone?: string; website?: string; link?: string }>(pageId, token, {
      fields: "about,category,emails,phone,website,link",
    });
    return {
      profile: {
        about: r.about ?? "",
        category: r.category || null,
        emails: (r.emails ?? []).filter(Boolean),
        phone: r.phone || null,
        website: r.website || null,
        link: r.link || `https://www.facebook.com/${encodeURIComponent(pageId)}`,
      },
      error: null,
    };
  } catch (e) {
    if (e instanceof GraphError) return { profile: null, error: e.friendly };
    throw e;
  }
}

/** Saves the Bio (Facebook's "about") to Facebook. Only on the owner's explicit press. */
export async function saveBio(pageId: string, about: string) {
  const token = await tokenFor(pageId);
  try {
    await graphPost(pageId, token, { about });
  } catch (e) {
    if (e instanceof GraphError) throw new PageDataError(e.friendly, e.isPermission || e.isTokenProblem ? 403 : 502);
    throw e;
  }
}

// ---- AI-only notes (Page settings) ---------------------------------------------------------------

export const NotesPatch = z
  .object({ persona: z.string().trim().max(LIMITS.persona), audience: z.string().trim().max(LIMITS.audience) })
  .partial()
  .strict();

/** Updates only the given keys of pages.settings, leaving the rest of Settings → Page untouched. */
export async function saveNotes(pageId: string, patch: z.infer<typeof NotesPatch>) {
  for (const key of ["persona", "audience"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    await q(`UPDATE pages SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object($2::text, $3::text) WHERE id = $1`, [pageId, key, value]);
  }
  const s = await getPageSettings(pageId);
  return { persona: s?.persona ?? "", audience: s?.audience ?? "" };
}

// ---- Signals (what the AI read) ----------------------------------------------------------------

async function dailyTotal(pageId: string, metric: string, fromDaysAgo: number, toDaysAgo: number) {
  const r = await one<{ total: number | null; n: number }>(
    `SELECT sum(value)::float8 AS total, count(*)::int AS n FROM page_daily
     WHERE page_id = $1 AND metric = $2 AND day >= current_date - $3::int AND day < current_date - $4::int`,
    [pageId, metric, fromDaysAgo, toDaysAgo],
  );
  return r && r.n ? r.total : null;
}

export async function signals(pageId: string, tz: string) {
  const followerRows = await q<{ day: string; value: number }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, value FROM page_daily
     WHERE page_id = $1 AND metric = 'followers' AND day >= current_date - 70 ORDER BY day`,
    [pageId],
  );
  const [reach, engagements, newFollows, reachBefore, latestDay] = await Promise.all([
    dailyTotal(pageId, "reach", 28, -1),
    dailyTotal(pageId, "engagements", 28, -1),
    dailyTotal(pageId, "new_follows", 28, -1),
    dailyTotal(pageId, "reach", 56, 28),
    one<{ day: string | null }>("SELECT to_char(max(day), 'YYYY-MM-DD') AS day FROM page_daily WHERE page_id = $1", [pageId]),
  ]);
  const facts = await strategyFacts(pageId, tz);
  const posts = await postsFor(pageId);
  const top = facts.bestSlots[0];
  return {
    followers: followerTrend(followerRows.map((r) => ({ day: r.day, value: Number(r.value) }))),
    newFollows28: newFollows,
    reach28: reach,
    reachChange: reach !== null && reachBefore ? (reach - reachBefore) / reachBefore : null,
    engagementRate28: engagementRate(engagements, reach),
    bestTime: top && top.liftVsMedian !== null ? { label: friendlySlot(top.when), lift: top.liftVsMedian, posts: top.posts } : null,
    bestPosts: bestPosts(posts).map((p) => ({
      name: postName(p),
      format: p.format,
      views: p.views,
      engagements: p.engagements,
      permalink: p.permalink,
      thumbnailUrl: p.thumbnail_url,
    })),
    byFormat: facts.byFormat.map((g) => ({ format: g.group, posts: g.posts, medianViews: g.medianViews, medianEngagements: g.medianEngagements })),
    byLength: facts.byLength.map((g) => ({ length: g.group, posts: g.posts, medianViews: g.medianViews })),
    bestSlots: facts.bestSlots.slice(0, 3).map((s) => ({ label: friendlySlot(s.when), posts: s.posts, lift: s.liftVsMedian })),
    rhythm: rhythmLine(facts, MIN_POSTS_FOR_STRATEGY),
    postCount: facts.postCount,
    minPosts: MIN_POSTS_FOR_STRATEGY,
    insightsTo: latestDay?.day ?? null,
    timezone: tz,
  };
}

// ---- Suggestions and ideas: storage --------------------------------------------------------------

export interface Suggestion {
  id: string;
  field: Field;
  current: string;
  proposed: string;
  why: string;
  provider: string;
  createdAt: string;
}
const suggestionRow = (r: Record<string, unknown>): Suggestion => ({
  id: r.id as string,
  field: r.field as Field,
  current: r.current as string,
  proposed: r.proposed as string,
  why: r.why as string,
  provider: r.provider as string,
  createdAt: iso(r.created_at)!,
});

export interface Idea {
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
const ideaRow = (r: Record<string, unknown>): Idea => ({
  id: r.id as string,
  title: r.title as string,
  description: r.description as string,
  pillar: (r.pillar as string) ?? null,
  format: r.format as string,
  suggestedTime: (r.suggested_time as string) ?? null,
  why: r.why as string,
  provider: r.provider as string,
  createdAt: iso(r.created_at)!,
});

export interface Pillar {
  name: string;
  share: number | null;
}
export interface Plan {
  pillars: Pillar[];
  provider: string;
  postCount: number;
  generatedAt: string;
}

export const openSuggestions = async (pageId: string) =>
  (await q<Record<string, unknown>>("SELECT * FROM page_data_suggestions WHERE page_id = $1 AND status = 'open' ORDER BY created_at DESC", [pageId])).map(suggestionRow);

export const openIdeas = async (pageId: string) =>
  (await q<Record<string, unknown>>("SELECT * FROM page_ideas WHERE page_id = $1 AND status = 'open' ORDER BY created_at DESC, title", [pageId])).map(ideaRow);

export async function getPlan(pageId: string): Promise<Plan | null> {
  const r = await one<Record<string, unknown>>("SELECT * FROM page_plans WHERE page_id = $1", [pageId]);
  return r ? { pillars: r.pillars as Pillar[], provider: r.provider as string, postCount: r.post_count as number, generatedAt: iso(r.generated_at)! } : null;
}

export async function getSuggestion(id: string) {
  const r = await one<Record<string, unknown>>(`SELECT * FROM page_data_suggestions WHERE id = $1 AND ${pageInWorkspace("$2")}`, [id, currentWorkspace()]);
  return r ? { ...suggestionRow(r), pageId: r.page_id as string, status: r.status as string } : null;
}
export async function setSuggestionStatus(id: string, status: "used" | "dismissed") {
  await q("UPDATE page_data_suggestions SET status = $2 WHERE id = $1", [id, status]);
}

export async function getIdea(id: string) {
  const r = await one<Record<string, unknown>>(`SELECT * FROM page_ideas WHERE id = $1 AND ${pageInWorkspace("$2")}`, [id, currentWorkspace()]);
  return r ? { ...ideaRow(r), pageId: r.page_id as string, status: r.status as string } : null;
}
export async function setIdeaStatus(id: string, status: "used" | "dismissed", postId: string | null) {
  await q("UPDATE page_ideas SET status = $2, post_id = COALESCE($3, post_id) WHERE id = $1", [id, status, postId]);
}

// ---- AI ------------------------------------------------------------------------------------------

const Proposal = z.object({
  proposed: z.string().describe("The full new text. Empty string when the current text is already good."),
  why: z.string().describe("One sentence citing a specific number or fact from the facts, e.g. 'Reels got 2.1× the median views (14 posts)'."),
});
const IdeaOut = z.object({
  title: z.string().describe("Short post idea, max 80 characters."),
  description: z.string().describe("What the photo shows, written as a photo description for an image model: subject, setting, light, mood. 1–3 sentences."),
  pillar: z.string().describe("Exactly one of the pillar names."),
  format: z.enum(IDEA_FORMATS),
  time: z.string().describe("Exactly one of the time options given, or empty string."),
  why: z.string().describe("One sentence citing a number from the facts."),
});
const PillarOut = z.object({
  name: z.string().describe("2–4 word theme, e.g. 'Coffee mornings'."),
  postNumbers: z.array(z.number().int()).describe("Numbers of the listed posts that belong to this theme."),
});
const SuggestResult = z.object({
  bio: Proposal.describe(`Facebook 'About' text, at most ${LIMITS.bio} characters, public and in the Page's own voice.`),
  persona: Proposal.describe(`Persona facts for the caption AI, at most ${LIMITS.persona} characters. Keep facts already there unless the data contradicts them.`),
  audience: Proposal.describe(`Who the audience is, at most ${LIMITS.audience} characters, from the data only.`),
  pillars: z.array(PillarOut).describe("3 to 5 content pillars."),
  ideas: z.array(IdeaOut).describe("5 post ideas."),
});
const MoreIdeasResult = z.object({ ideas: z.array(IdeaOut).describe("5 new post ideas, different from the existing ones.") });

const SYSTEM = `You help the owner of a Facebook Page keep its profile and content plan sharp.
You receive facts computed from the Page's own history: post insights, follower counts, posted captions and the current profile texts.

Rules:
- Never invent numbers, demographics, locations, trends or benchmarks. Every "why" cites a number or fact that appears in the facts.
- Facebook no longer reports audience age, gender or location; do not mention them unless the current texts already state them.
- Suggest a new text only when it would clearly be better; otherwise return an empty "proposed".
- Keep the Page's voice and language. No hashtags in the Bio. No engagement bait (tag a friend, comment YES).
- Post ideas must fit what the Page already posts and be easy to make as a single photo post.
- Write plainly. No preamble.`;

/** Everything the AI may use, as numbered lists so its answers can be checked against them. */
async function suggestionInput(pageId: string, pageName: string, tz: string) {
  const [settings, profileRead, sig, captions, videoPosts] = await Promise.all([
    getPageSettings(pageId),
    readProfile(pageId),
    signals(pageId, tz),
    q<{ caption: string; posted_at: Date }>(
      "SELECT caption, posted_at FROM photo_posts WHERE page_id = $1 AND status = 'posted' ORDER BY posted_at DESC NULLS LAST LIMIT 15",
      [pageId],
    ),
    postsFor(pageId),
  ]);
  const facts = await strategyFacts(pageId, tz);
  const listed = videoPosts
    .filter((p) => p.views !== null)
    .slice(0, 40)
    .map((p) => ({ name: postName(p), format: p.format, views: p.views, engagements: p.engagements }));
  const timeOptions = facts.bestSlots.length ? facts.bestSlots.slice(0, 5).map((s) => friendlySlot(s.when)) : [];
  if (listed.length + captions.length < MIN_POSTS_FOR_SUGGESTIONS) {
    throw new NotEnoughHistory(`Needs at least ${MIN_POSTS_FOR_SUGGESTIONS} posts to learn from; this Page has ${listed.length + captions.length}.`);
  }
  const current = {
    bio: profileRead.profile?.about ?? "",
    persona: settings?.persona ?? "",
    audience: settings?.audience ?? "",
  };
  const prompt = [
    `Page: ${pageName}`,
    settings?.category ? `What the Page posts: ${settings.category}` : "",
    profileRead.profile?.category ? `Facebook category: ${profileRead.profile.category}` : "",
    `Current texts (JSON): ${JSON.stringify(current)}`,
    `Facts (JSON, times local to ${tz}): ${JSON.stringify({
      followers: sig.followers,
      newFollowsLast28Days: sig.newFollows28,
      reachLast28Days: sig.reach28,
      engagementRateLast28Days: sig.engagementRate28,
      ...facts,
    })}`,
    `Numbered posts with insights (last 90 days): ${JSON.stringify(listed.map((p, i) => ({ n: i + 1, ...p })))}`,
    captions.length ? `Recent photo post captions (no insights stored): ${JSON.stringify(captions.map((c) => c.caption.slice(0, 300)))}` : "",
    `Time options for ideas: ${timeOptions.length ? JSON.stringify(timeOptions) : "none (leave time empty)"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { prompt, current, listed, timeOptions, profileAvailable: !!profileRead.profile, postCount: listed.length + captions.length };
}

function cleanIdeas(raw: z.infer<typeof IdeaOut>[], pillars: string[], timeOptions: string[], existing: string[]) {
  const seen = new Set(existing.map((t) => t.toLowerCase()));
  const out: Omit<Idea, "id" | "provider" | "createdAt">[] = [];
  for (const i of raw) {
    const title = i.title.trim().slice(0, LIMITS.title);
    if (!title || seen.has(title.toLowerCase()) || !i.description.trim()) continue;
    seen.add(title.toLowerCase());
    out.push({
      title,
      description: i.description.trim().slice(0, LIMITS.description),
      // Without saved pillars, keep the AI's own theme name so the row still says what it's about.
      pillar: pillars.length ? oneOf(i.pillar, pillars) : i.pillar.trim().slice(0, 40) || null,
      format: oneOf(i.format, [...IDEA_FORMATS]) ?? "photo",
      suggestedTime: oneOf(i.time, timeOptions),
      why: i.why.trim().slice(0, LIMITS.why),
    });
  }
  return out.slice(0, 8);
}

async function insertIdeas(pageId: string, ideas: ReturnType<typeof cleanIdeas>, provider: string) {
  for (const i of ideas) {
    await q(
      `INSERT INTO page_ideas (id, page_id, title, description, pillar, format, suggested_time, why, provider) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [randomUUID(), pageId, i.title, i.description, i.pillar, i.format, i.suggestedTime, i.why, provider],
    );
  }
  // Keep the list short: the oldest open ideas beyond the cap are dismissed.
  await q(
    `UPDATE page_ideas SET status = 'dismissed' WHERE id IN (
       SELECT id FROM page_ideas WHERE page_id = $1 AND status = 'open' ORDER BY created_at DESC OFFSET $2)`,
    [pageId, MAX_OPEN_IDEAS],
  );
}

/**
 * Asks the Page's AI for new versions of the three texts, content pillars and five ideas. Saves nothing when the
 * request is stopped. Earlier open suggestions and ideas are replaced (dismissed) by the new run.
 */
export async function suggestFromInsights(pageId: string, pageName: string, tz: string, signal: AbortSignal) {
  const input = await suggestionInput(pageId, pageName, tz);
  const provider = await getProvider("Page suggestions", await getPageSettings(pageId), pageId);
  const result = await provider.generateJson({ system: SYSTEM, prompt: input.prompt, schema: SuggestResult, effort: "medium", signal });
  if (signal.aborted) throw new PageDataError("Stopped · nothing saved", 499);

  const pillarsRaw = result.pillars.filter((p) => p.name.trim()).slice(0, 5);
  const shares = pillarShares(pillarsRaw, input.listed);
  const pillars: Pillar[] = pillarsRaw.map((p, i) => ({ name: p.name.trim().slice(0, 40), share: shares[i] ?? null }));

  for (const field of FIELDS) {
    if (field === "bio" && !input.profileAvailable) continue; // can't compare against a Bio we couldn't read
    const proposed = cleanProposal(field, input.current[field], result[field].proposed);
    if (!proposed) continue;
    await q("UPDATE page_data_suggestions SET status = 'dismissed' WHERE page_id = $1 AND field = $2 AND status = 'open'", [pageId, field]);
    await q(`INSERT INTO page_data_suggestions (id, page_id, field, current, proposed, why, provider) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
      randomUUID(),
      pageId,
      field,
      input.current[field],
      proposed,
      result[field].why.trim().slice(0, LIMITS.why),
      provider.label,
    ]);
  }
  await q(
    `INSERT INTO page_plans (page_id, pillars, provider, post_count, generated_at) VALUES ($1,$2,$3,$4,now())
     ON CONFLICT (page_id) DO UPDATE SET pillars = excluded.pillars, provider = excluded.provider, post_count = excluded.post_count, generated_at = excluded.generated_at`,
    [pageId, JSON.stringify(pillars), provider.label, input.postCount],
  );
  await q("UPDATE page_ideas SET status = 'dismissed' WHERE page_id = $1 AND status = 'open'", [pageId]);
  await insertIdeas(
    pageId,
    cleanIdeas(
      result.ideas,
      pillars.map((p) => p.name),
      input.timeOptions,
      [],
    ),
    provider.label,
  );
  return { provider: provider.label };
}

/** Five more ideas that fit the saved pillars and differ from the open ones. */
export async function moreIdeas(pageId: string, pageName: string, tz: string, signal: AbortSignal) {
  const input = await suggestionInput(pageId, pageName, tz);
  const [plan, open] = await Promise.all([getPlan(pageId), openIdeas(pageId)]);
  const pillars = plan?.pillars.map((p) => p.name) ?? [];
  const provider = await getProvider("Content ideas", await getPageSettings(pageId), pageId);
  const result = await provider.generateJson({
    system: SYSTEM,
    prompt: `${input.prompt}\n\nPillars: ${pillars.length ? JSON.stringify(pillars) : "none yet (use a short theme name)"}\n\nExisting ideas, do not repeat: ${JSON.stringify(open.map((i) => i.title))}`,
    schema: MoreIdeasResult,
    effort: "low",
    signal,
  });
  if (signal.aborted) throw new PageDataError("Stopped · nothing saved", 499);
  const ideas = cleanIdeas(
    result.ideas,
    pillars,
    input.timeOptions,
    open.map((i) => i.title),
  );
  await insertIdeas(pageId, ideas, provider.label);
  return { provider: provider.label, added: ideas.length };
}
