import { z } from "zod";
import { captionBrief, CaptionResult, normalizeHashtags, type CaptionContext } from "../ai/captions.js";
import { AiError, type RequestRef } from "../ai/providers.js";
import { one, q } from "../db.js";
import { keepAiLabel } from "../motion/rules.js";
import { currentWorkspace } from "../workspace.js";
import { keepMovieWords, type SavedWords } from "../youtube/words.js";
import { cleanTags, cleanTitles } from "../youtube/wordsPrompt.js";
import { updateBatch, type Batch } from "./repository.js";

/**
 * A movie's words written by AI in one call (Figma 107): the caption, hashtags and self-review as before, with titles
 * to choose from and, when the video also goes to YouTube with these words, its tags. The first version is kept at
 * once. A rewrite of a caption that is already there waits in `next` until the person keeps it.
 */

const Answer = CaptionResult.extend({
  titles: z.array(z.string()).describe("Exactly 3 different titles for the video, the best first. Each under 70 characters when possible, never over 100."),
  tags: z.array(z.string()).describe("Search phrases for YouTube, without #: 8 to 15 when they are asked for, otherwise an empty list."),
});

const also = (tags: boolean) => `Besides the caption, hashtags and checks, also write:
- titles: three titles for the video, the best first. Each opens with the most gripping true thing in it, then says what it is where that helps people find it. Main search words near the start, under 70 characters when possible and never over 100, at most one word in capitals, no emoji. The three take different angles, not the same sentence turned around.
${tags ? "- tags: 8 to 15 short phrases people would really type to find this video on YouTube, from exact to broad, without #. Viewers don't see them." : "- tags: an empty list."}
Titles and tags follow the same honesty rules as the caption: only what the material says, nothing invented.`;

export interface WordsAsk {
  /** What the person wants different, or wants stressed, in their own words. */
  change?: string;
  /** What is in the fields now, saved or not. */
  current?: { caption: string; hashtags: string[] };
  /** The video goes to YouTube with these words, so it needs tags. */
  tags: boolean;
}
export interface WrittenWords {
  caption: string;
  hashtags: string[];
  checks: z.infer<typeof CaptionResult>["checks"];
  titles: string[];
  tags: string[];
  /** The provider's name, as the movie's draft line shows it. */
  provider: string;
  model: string;
  costUsd: number | null;
  prompt: string;
  request: RequestRef | null;
}
/** The stored column. */
interface Kept {
  titles: string[];
  model: string;
  costUsd: number | null;
  prompt: string;
  next?: WrittenWords;
}
export class Stopped extends Error {}

export async function writeMovieWords(batch: Batch, ask: WordsAsk, context: CaptionContext, stop?: AbortSignal): Promise<WrittenWords> {
  const { provider, system: instruction, lines } = await captionBrief(batch, context);
  const system = `${instruction}\n\n${also(ask.tags)}`;
  const now = ask.current?.caption.trim() ?? "";
  const all = "the caption, hashtags, self-review checks, titles and tags";
  if (ask.change && now) {
    lines.push("", "Current caption:", now, "", "Current hashtags: " + (ask.current?.hashtags ?? []).join(" "), "");
    lines.push("The person you write for asks for this change. Follow it, but not beyond the rules above:", ask.change, "", `Change only what that needs and keep every other word as it is. Then give ${all} for the result.`);
  } else {
    if (ask.change) lines.push("", "The person you write for adds this. Follow it, but not beyond the rules above:", ask.change);
    lines.push("", `Write ${all}.`);
  }
  const prompt = lines.join("\n");

  let request: RequestRef | null = null;
  let costUsd: number | null = null;
  let answer: z.infer<typeof Answer>;
  try {
    answer = await provider.generateJson({
      system,
      prompt,
      schema: Answer,
      effort: "medium",
      signal: stop,
      onCost: (usd) => {
        if (usd !== null) costUsd = (costUsd ?? 0) + usd;
      },
      onRequest: (r) => (request = r),
    });
  } catch (e) {
    if (stop?.aborted) throw new Stopped();
    throw e;
  }
  if (stop?.aborted) throw new Stopped();
  const caption = answer.caption.trim();
  if (!caption) throw new AiError("The AI's answer had no caption. Try again.");
  const made = request as RequestRef | null;
  return {
    caption,
    // A label someone turned on stays through every rewrite. It is never added here.
    hashtags: keepAiLabel(normalizeHashtags(answer.hashtags), ask.current?.hashtags ?? batch.hashtags),
    checks: answer.checks.slice(0, 8),
    titles: cleanTitles(answer.titles).slice(0, 3),
    tags: ask.tags ? cleanTags(answer.tags) : [],
    provider: provider.label,
    model: made?.model ?? provider.label,
    costUsd: costUsd as number | null,
    prompt: `${system}\n\n${prompt}`,
    request: made,
  };
}

/** The words become the movie's own. With `tagsFor` (a Page whose owner asked), the tags are kept for YouTube too. */
export async function keepWritten(batch: Batch, w: WrittenWords, tagsFor: string | null): Promise<{ batch: Batch; youtube: SavedWords | null }> {
  const saved = await updateBatch(batch.id, {
    caption: w.caption,
    hashtags: w.hashtags,
    checks: w.checks,
    captionProvider: w.provider,
    captionGeneratedAt: new Date().toISOString(),
    captionDraft: batch.captionDraft + 1,
  });
  const kept: Kept = { titles: w.titles, model: w.model, costUsd: w.costUsd, prompt: w.prompt };
  await q("UPDATE batches SET words_ai = $2 WHERE id = $1 AND workspace_id = $3", [batch.id, JSON.stringify(kept), currentWorkspace()]);
  const [title = saved.title, ...others] = w.titles;
  const youtube =
    tagsFor && w.tags.length
      ? await keepMovieWords(tagsFor, batch.id, {
          title,
          others,
          description: w.caption,
          hashtags: w.hashtags.slice(0, 3),
          tags: w.tags,
          // As the movie's page reads them, so it can tell when the caption changed since.
          from: { title: saved.title, text: [w.caption, w.hashtags.join(" ")].filter(Boolean).join("\n\n") },
          model: w.model,
          costUsd: w.costUsd,
          prompt: w.prompt,
        })
      : null;
  return { batch: { ...saved, wordsAi: { titles: kept.titles, model: kept.model, costUsd: kept.costUsd } }, youtube };
}

const stored = async (id: string) => (await one<{ words_ai: Kept | null }>("SELECT words_ai FROM batches WHERE id = $1 AND workspace_id = $2", [id, currentWorkspace()]))?.words_ai ?? null;

/** A rewrite waits until the person keeps it. Another one takes its place. */
export async function holdWritten(id: string, w: WrittenWords): Promise<void> {
  await q("UPDATE batches SET words_ai = coalesce(words_ai, '{}'::jsonb) || jsonb_build_object('next', $2::jsonb) WHERE id = $1 AND workspace_id = $3", [id, JSON.stringify(w), currentWorkspace()]);
}
export const heldWritten = async (id: string): Promise<WrittenWords | null> => (await stored(id))?.next ?? null;
/** What was sent to the AI for the version on the screen: the one that waits, else the one kept. */
export async function writtenPrompt(id: string): Promise<string | null> {
  const k = await stored(id);
  return k?.next?.prompt ?? k?.prompt ?? null;
}
