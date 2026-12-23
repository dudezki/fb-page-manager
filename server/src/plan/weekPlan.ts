import { randomUUID } from "node:crypto";
import { getProvider } from "../ai/providers.js";
import { scoredTimes, strategyFacts } from "../analytics/stats.js";
import { one, q, tx } from "../db.js";
import { currentWorkspace, pageInWorkspace } from "../workspace.js";
import { getPage } from "../facebook/pages.js";
import { getPlan } from "../pageData/pageData.js";
import { getPageSettings, timezoneFor } from "../pageSettings.js";
import { identityBlock } from "../pageSettingsSchema.js";
import { forPlan } from "../spend/context.js";
import { leaksPersonaNotes } from "../studio/captionCheck.js";
import { assertDraftRoom, getPhotoPost, updateDraft, type PhotoPost } from "../studio/photoPosts.js";
import { CAPTION_RULES, getCharacter, LIMITS, normalizeHashtags, StudioError, type Character } from "../studio/studio.js";
import { bySlot, catalogText, dayIn, freeTimes, pickTimes, REPEAT_DAYS, repeats, setupLine, slotLabel, weekBounds, WeekIdeas, type PlanIdea } from "./ideas.js";

/**
 * Plan a week (Figma 40): the AI drafts up to seven photo posts, one a day, at the Page's best free times. Each idea is
 * an ordinary draft in Posts, so making its photo, editing it and scheduling it use the same code as any other draft.
 * Nothing here makes a photo or reaches Facebook.
 */

export interface PlanRequest {
  /** First of the seven days, YYYY-MM-DD in `tz`, the person's own time zone (as on the calendar). */
  start: string;
  tz: string;
  posts: number;
  characterId: string;
  steer: string;
}

const STOPPED = () => new StudioError("Stopped · nothing saved. The provider may still charge for the part it finished.", 499);

/** Times something already sits at in this week: scheduled posts and movies, and drafts another plan put there. */
async function takenTimes(pageId: string, from: Date, to: Date) {
  return q<{ at: Date; photo: boolean }>(
    `SELECT scheduled_for AS at, false AS photo FROM batches WHERE page_id = $1 AND status IN ('scheduled','uploading') AND scheduled_for >= $2 AND scheduled_for < $3
     UNION ALL SELECT scheduled_for, true FROM photo_posts WHERE page_id = $1 AND status = 'scheduled' AND scheduled_for >= $2 AND scheduled_for < $3
     UNION ALL SELECT planned_for, true FROM photo_posts WHERE page_id = $1 AND status = 'draft' AND planned_for >= $2 AND planned_for < $3`,
    [pageId, from, to],
  );
}

/** One open time on each day of the week that has no post yet, and on how many days a photo post already sits. Best times use the Page's time zone, days the person's. */
async function openDays(pageId: string, start: string, tz: string) {
  const { from, to } = weekBounds(start, tz);
  const [times, taken] = await Promise.all([scoredTimes(pageId, await timezoneFor(pageId), from, to), takenTimes(pageId, from, to)]);
  return { free: freeTimes(times, taken.map((t) => t.at), tz), photoDays: new Set(taken.filter((t) => t.photo).map((t) => dayIn(t.at, tz))).size };
}

/** The Page has a category, persona or audience for the ideas to fit. */
export const hasFacts = (s: Awaited<ReturnType<typeof getPageSettings>>) => !!(s && (s.category || s.persona || s.audience));

/** Average cost of recent photos by model, for the estimates. Models without a known cost are left out. */
async function photoCosts() {
  const rows = await q<{ model: string; cost: number }>(
    `SELECT model, avg(cost_usd)::float8 AS cost FROM ai_spend
     WHERE what = 'Photo' AND cost_usd IS NOT NULL AND created_at > now() - interval '60 days' AND workspace_id = $1 GROUP BY model`,
    [currentWorkspace()],
  );
  return Object.fromEntries(rows.map((r) => [r.model, r.cost]));
}

/** What the drawer needs for one week: how many days are free, whether the Page has facts, and what things cost. */
export async function planSetup(pageId: string, start: string, tz: string) {
  const { from, to } = weekBounds(start, tz);
  const [{ free }, settings, open, ideas, photos] = await Promise.all([
    openDays(pageId, start, tz),
    getPageSettings(pageId),
    one<{ id: string }>(
      `SELECT w.id FROM week_plans w JOIN photo_posts p ON p.plan_id = w.id
       WHERE w.page_id = $1 AND p.status = 'draft' AND p.planned_for >= $2 AND p.planned_for < $3 ORDER BY w.created_at DESC LIMIT 1`,
      [pageId, from, to],
    ),
    one<{ cost: number | null }>(
      `SELECT avg(cost_usd)::float8 AS cost FROM (
         SELECT cost_usd FROM ai_spend WHERE what = 'Week ideas' AND page_id = $1 AND cost_usd IS NOT NULL ORDER BY created_at DESC LIMIT 5) x`,
      [pageId],
    ),
    photoCosts(),
  ]);
  return {
    free: free.length,
    hasFacts: hasFacts(settings),
    openPlanId: open?.id ?? null,
    ideasCostUsd: ideas?.cost ?? null,
    photoCostsUsd: photos,
  };
}

// ---- The prompt --------------------------------------------------------------------------------

const SYSTEM = `You plan photo posts for a Facebook Page run by an AI influencer persona.
You get facts about the Page, what it posted before, how that did, and a list of numbered times. Write one photo post idea for each time.

Ideas:
- Follow the owner's wishes first, then the content plan, the audience and what worked before.
- Every idea is one photo of the persona, alone, easy to picture and different from the others: vary the shot, place, outfit and mood.
- Never repeat an idea from the posts that already exist, drafts included, not even reworded.
- An outfit or place may come back only on the same day as the post that used it, or the day before or after. Otherwise pick one that no post within ${REPEAT_DAYS} days uses.
- Use a holiday or season only when the date really falls on it.
- Fit the idea to its day and hour: the light at that time, a weekday or a weekend.
- Pick shot, mood, place, environment, outfit and colour only by the ids in the lists. The outfit must suit the place and the weather.
- Keep every photo suitable for a general audience.
- Never invent numbers, events, brands or real people.

Captions:
${CAPTION_RULES}`;

async function catalogOutfits() {
  const rows = await q<{ id: string; name: string; kind: string }>("SELECT id, name, kind FROM wardrobe_outfits WHERE archived_at IS NULL AND (workspace_id IS NULL OR workspace_id = $1) ORDER BY sort, name", [currentWorkspace()]);
  // A saved outfit keeps the colours of its pieces.
  return rows.map((r) => ({ id: r.id, name: r.name, colours: r.kind !== "saved" }));
}

/** The posts nearest to these times, then drafts without a time: what new ideas must not repeat. */
async function existingPosts(pageId: string, slots: Date[]) {
  const rows = await q<{ at: Date | null; title: string | null; caption: string; outfit: string | null; outfit_name: string | null; outfit_colour: string | null; place: string | null }>(
    `SELECT x.at, x.idea_title AS title, x.caption, x.outfit, x.outfit_name, x.outfit_colour, x.place FROM (
       SELECT p.*, COALESCE(p.scheduled_for, p.posted_at, p.planned_for) AS at,
              CASE WHEN p.outfit_custom IS NOT NULL THEN 'Custom outfit' ELSE o.name END AS outfit_name
       FROM photo_posts p LEFT JOIN wardrobe_outfits o ON o.id = p.outfit
       WHERE p.page_id = $1 AND (btrim(p.caption) <> '' OR p.idea_title IS NOT NULL)
     ) x ORDER BY abs(extract(epoch FROM x.at - $2::timestamptz)) NULLS LAST, x.created_at DESC LIMIT 40`,
    [pageId, slots[Math.floor(slots.length / 2)]],
  );
  return rows.map((r) => ({
    at: r.at,
    title: r.title ?? "",
    outfit: r.outfit,
    place: r.place,
    caption: r.caption.replace(/\s+/g, " ").trim().slice(0, 160),
    setup: setupLine({ shot: null, mood: null, environment: null, place: r.place, outfitColour: r.outfit_colour }, r.outfit_name),
  }));
}

/** Everything the AI reads: Page data, the persona, what worked, recent posts, and the times to fill. */
async function writePrompt(o: { pageId: string; character: Character; steer: string; slots: Date[]; tz: string }) {
  const pageTz = await timezoneFor(o.pageId);
  const [page, settings, plan, facts, existing, outfits] = await Promise.all([
    getPage(o.pageId),
    getPageSettings(o.pageId),
    getPlan(o.pageId),
    strategyFacts(o.pageId, pageTz),
    existingPosts(o.pageId, o.slots),
    catalogOutfits(),
  ]);
  const c = o.character;
  const identity = settings ? identityBlock(page?.name ?? "", settings) : "";
  const pillars = (plan?.pillars ?? []).map((p) => (p.share === null ? p.name : `${p.name} (${Math.round(p.share * 100)}% of posts so far)`));
  const prompt = [
    identity || `Facebook Page: ${page?.name ?? ""}`,
    page?.captionRules.length ? `Page-specific rules:\n- ${page.captionRules.join("\n- ")}` : "",
    `Persona: ${c.name}${c.look.trim() ? `\nLook: ${c.look.trim()}` : ""}${c.voice.trim() ? `\n<voice>\n${c.voice.trim()}\n</voice>` : ""}`,
    pillars.length ? `Content plan, the Page's themes: ${pillars.join("; ")}` : "",
    facts.postCount
      ? `What worked (videos with insights, last 90 days, times in ${pageTz}): ${JSON.stringify({
          posts: facts.postCount,
          postsPerWeek: Math.round(facts.postsPerWeek * 10) / 10,
          bestTimes: facts.bestSlots,
          mostViewed: facts.topPosts.map((p) => ({ firstLine: p.firstLine || p.title, views: p.views, engagements: p.engagements })),
          leastViewed: facts.bottomPosts.map((p) => ({ firstLine: p.firstLine || p.title, views: p.views })),
        })}`
      : "",
    existing.length
      ? `Posts that already exist, scheduled, posted or drafted (time: idea, caption [outfit and place]):\n${existing
          .map((e) => `- ${e.at ? slotLabel(e.at, o.tz) : "No time yet"}: ${[e.title, e.caption].filter(Boolean).join(" · ")}${e.setup ? ` [${e.setup}]` : ""}`)
          .join("\n")}`
      : "",
    `Lists to pick from (id = name):\n${catalogText(outfits)}`,
    `Times to fill:\n${o.slots.map((s, i) => `${i + 1}. ${slotLabel(s, o.tz)}`).join("\n")}`,
    o.steer.trim() ? `The owner's wishes (follow these): ${o.steer.trim()}` : "",
    `Write ${o.slots.length === 1 ? "1 idea" : `${o.slots.length} ideas, one for each time`}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { prompt, outfits, settings, existing };
}

async function askForIdeas(o: Parameters<typeof writePrompt>[0] & { what: string }, stop: AbortSignal) {
  const { prompt, outfits, settings, existing } = await writePrompt(o);
  const provider = await getProvider(o.what, settings, o.pageId);
  const ask = async (p: string) => {
    try {
      return await provider.generateJson({ system: SYSTEM, prompt: p, schema: WeekIdeas, effort: "low", signal: stop });
    } catch (e) {
      if (stop.aborted) throw STOPPED();
      throw e;
    }
  };
  const notes = [o.character.voice, o.character.look];
  let r = await ask(prompt);
  // As with single captions: smaller models sometimes paste the persona's notes, so ask once more, plainly.
  if (r.ideas.some((i) => leaksPersonaNotes(i.caption, notes)))
    r = await ask(`${prompt}\n\nIn your last answer a caption copied the persona's notes or used formatting. Write captions about the photo only, in plain text, following the voice without mentioning it.`);
  if (stop.aborted) throw STOPPED();
  const ideas = bySlot(r.ideas, o.slots.length, outfits);
  // The AI was told what not to repeat; its answer is checked, and only the ideas that do repeat are replaced, once.
  const found = repeats(ideas, o.slots, existing, o.tz);
  if (found.size) {
    const list = [...found].map(([slot, x]) => {
      const i = ideas.get(slot)!;
      const what = [x.idea && "the idea", x.outfit && `the outfit ${i.outfit}`, x.place && `the place ${i.place}`].filter(Boolean).join(" and ");
      return `- Time ${slot}, "${i.title}": ${what} already used`;
    });
    const kept = [...ideas].filter(([slot]) => !found.has(slot)).map(([slot, i]) => `- Time ${slot}: ${i.title} [${[i.outfit, i.place].filter(Boolean).join(", ")}]`);
    const again = bySlot(
      (await ask(`${prompt}\n\nYour last answer repeated something:\n${list.join("\n")}\nWrite new ideas for only these times, each with its own number.${kept.length ? ` These stay, so don't repeat them either:\n${kept.join("\n")}` : ""}`)).ideas,
      o.slots.length,
      outfits,
    );
    for (const slot of found.keys()) if (again.has(slot)) ideas.set(slot, again.get(slot)!);
    if (stop.aborted) throw STOPPED();
    // An outfit or place that still repeats is easy to change in the draft (or was asked for); the same idea twice is not kept.
    for (const [slot, x] of repeats(ideas, o.slots, existing, o.tz)) if (x.idea) ideas.delete(slot);
    if (!ideas.size) throw new StudioError("the model kept repeating earlier ideas. Try again, or steer it.", 502);
  }
  if (!ideas.size) throw new StudioError("the model gave no usable ideas.", 502);
  return { ideas, provider: provider.label };
}

/** `fill`: `posts` is what the week should have in all, so only the missing ones are asked for, as far as days are free. */
async function prepare(pageId: string, r: PlanRequest, fill = false) {
  const character = await getCharacter(r.characterId);
  if (!character || character.pageId !== pageId) throw new StudioError("Character not found on this Page.", 404);
  const { free, photoDays } = await openDays(pageId, r.start, r.tz);
  if (fill) return { character, slots: pickTimes(free, Math.max(0, r.posts - photoDays)) };
  if (!free.length) throw new StudioError("Every day in this week has a post. Pick another week.", 409);
  if (free.length < r.posts) throw new StudioError(`Only ${free.length} ${free.length === 1 ? "day is" : "days are"} still free in this week. Ask for fewer posts.`, 409);
  return { character, slots: pickTimes(free, r.posts) };
}

/** The exact text the AI would get, for "See the full prompt". Calls no AI. */
export async function planPrompt(pageId: string, r: PlanRequest) {
  const { character, slots } = await prepare(pageId, r);
  return `${SYSTEM}\n\n${(await writePrompt({ pageId, character, steer: r.steer, slots, tz: r.tz })).prompt}`;
}

const fields = (i: PlanIdea) => ({
  prompt: i.prompt,
  shot: i.shot,
  mood: i.mood,
  place: i.place,
  environment: i.environment,
  outfit: i.outfit,
  outfitColour: i.outfitColour,
  caption: i.caption.slice(0, LIMITS.caption),
  tagsText: normalizeHashtags(i.hashtags).join(" "),
});

/**
 * Drafts the week. All of it is saved together at the end, so Stop before then leaves nothing behind. `automatic` (Post
 * automation) tops the week up to `posts` instead, and returns null when it already has them.
 */
export async function draftWeek(pageId: string, userId: string | null, r: PlanRequest, stop: AbortSignal): Promise<string>;
export async function draftWeek(pageId: string, userId: string | null, r: PlanRequest, stop: AbortSignal, o: { automatic: true }): Promise<string | null>;
export async function draftWeek(pageId: string, userId: string | null, r: PlanRequest, stop: AbortSignal, o?: { automatic: true }): Promise<string | null> {
  const automatic = !!o?.automatic;
  const { character, slots } = await prepare(pageId, r, automatic);
  if (!slots.length) return null;
  await assertDraftRoom(pageId, slots.length);
  const id = randomUUID();
  const { ideas, provider } = await forPlan(id, () => askForIdeas({ what: "Week ideas", pageId, character, steer: r.steer, slots, tz: r.tz }, stop));
  await tx(async (c) => {
    await c.query("INSERT INTO week_plans (id, page_id, character_id, first_day, timezone, steer, provider, created_by, automatic) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [
      id,
      pageId,
      character.id,
      r.start,
      r.tz,
      r.steer.trim(),
      provider,
      userId,
      automatic,
    ]);
    for (const [slot, idea] of ideas) {
      const f = fields(idea);
      await c.query(
        `INSERT INTO photo_posts (id, page_id, status, created_by, character_id, plan_id, idea_title, planned_for, prompt, shot, mood, place, environment, outfit, outfit_colour, caption, tags_text)
         VALUES ($1,$2,'draft',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [randomUUID(), pageId, userId, character.id, id, idea.title, slots[slot - 1], f.prompt, f.shot, f.mood, f.place, f.environment, f.outfit, f.outfitColour, f.caption, f.tagsText],
      );
    }
  });
  return id;
}

/** A different idea for one draft's day. Photos already made stay with the draft but are no longer the chosen one. */
export async function changeIdea(post: PhotoPost, stop: AbortSignal) {
  if (post.status !== "draft") throw new StudioError("This post is already on Facebook.", 409);
  if (!post.planId || !post.plannedFor) throw new StudioError("This draft isn't part of a week plan.", 409);
  const planId = post.planId;
  const plan = (await one<{ steer: string; timezone: string }>("SELECT steer, timezone FROM week_plans WHERE id = $1", [planId]))!;
  const character = post.characterId ? await getCharacter(post.characterId) : null;
  if (!character) throw new StudioError("This idea has no character any more. Open the draft and pick one.", 409);
  const { ideas } = await forPlan(planId, () =>
    askForIdeas(
      { what: "One idea", pageId: post.pageId, character, steer: plan.steer, slots: [new Date(post.plannedFor!)], tz: plan.timezone },
      stop,
    ),
  );
  const idea = ideas.get(1)!;
  await updateDraft(post, { ...fields(idea), outfitCustom: null, outfitOccasion: null, imageIds: [] });
  await q("UPDATE photo_posts SET idea_title = $2 WHERE id = $1", [post.id, idea.title]);
  return (await getPhotoPost(post.id))!;
}

// ---- Reading a plan ----------------------------------------------------------------------------

export async function getWeekPlan(id: string) {
  const w = await one<{ page_id: string; first_day: string }>(`SELECT page_id, to_char(first_day, 'YYYY-MM-DD') AS first_day FROM week_plans WHERE id = $1 AND ${pageInWorkspace("$2")}`, [id, currentWorkspace()]);
  if (!w) return null;
  const [rows, cost, photoCostsUsd] = await Promise.all([
    q<{ id: string; outfit_name: string | null }>(
      `SELECT p.id, CASE WHEN p.outfit_custom IS NOT NULL THEN 'Custom outfit' ELSE o.name END AS outfit_name
       FROM photo_posts p LEFT JOIN wardrobe_outfits o ON o.id = p.outfit WHERE p.plan_id = $1 ORDER BY COALESCE(p.scheduled_for, p.planned_for)`,
      [id],
    ),
    one<{ cost: number | null }>("SELECT sum(cost_usd)::float8 AS cost FROM ai_spend WHERE plan_id = $1", [id]),
    photoCosts(),
  ]);
  const posts = await Promise.all(
    rows.map(async (r) => {
      const post = await getPhotoPost(r.id);
      return post && { ...post, setup: setupLine(post, r.outfit_name) };
    }),
  );
  return { id, pageId: w.page_id, start: w.first_day, costUsd: cost?.cost ?? null, photoCostsUsd, posts: posts.filter((p) => !!p) };
}
