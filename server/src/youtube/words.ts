import { AiError, getProvider } from "../ai/providers.js";
import { getBatch } from "../batches/repository.js";
import { one, q } from "../db.js";
import { getPage } from "../facebook/pages.js";
import { getPageSettings } from "../pageSettings.js";
import { currentWorkspace } from "../workspace.js";
import { mustBeOpen, youtubeOpen } from "./access.js";
import { getTwin } from "./channels.js";
import { YouTubeError } from "./google.js";
import { Answer, toWords, wordsPrompt, type Material, type Words } from "./wordsPrompt.js";

/**
 * AI's title, description, hashtags and tags for a video on its way to YouTube (Figma 92). A suggestion for the form:
 * nothing is uploaded or changed on YouTube by it. The first version is kept at once; a changed one waits in `next`
 * until the person keeps it.
 */
export type WordsFor = { pageId: string } & ({ movieId: string } | { videoId: string });
export interface SavedWords extends Words {
  /** What it was written from, so the form can tell when that changed. */
  from: { title: string; text: string };
  model: string;
  costUsd: number | null;
  prompt: string;
  /**
   * The video goes up with the movie's own title, caption and hashtags (Figma 107): of these words only the tags and
   * the other titles are used. Left out: YouTube has words of its own, as every video did before.
   */
  follows?: true;
}
export interface WordsRequest {
  title: string;
  text: string;
  change?: string;
  current?: Material["current"];
  /** Written for a video that keeps the movie's own words. Kept at once: nothing of the person's is replaced by it. */
  follows?: boolean;
}

/** The movie behind it, if any: a video posted from here shares its movie's words. */
async function subject(f: WordsFor) {
  const movie =
    "movieId" in f
      ? await one<{ id: string }>("SELECT id FROM batches WHERE id = $1 AND page_id = $2 AND workspace_id = $3", [f.movieId, f.pageId, currentWorkspace()])
      : await one<{ id: string }>("SELECT id FROM batches WHERE fb_video_id = $1 AND page_id = $2 AND workspace_id = $3 LIMIT 1", [f.videoId, f.pageId, currentWorkspace()]);
  if ("movieId" in f && !movie) throw new YouTubeError("Save the movie's Page first.", 404);
  return movie ? { column: "batch_id" as const, id: movie.id, movie: await getBatch(movie.id) } : { column: "fb_video_id" as const, id: (f as { videoId: string }).videoId, movie: null };
}

export async function savedWords(f: WordsFor): Promise<SavedWords | null> {
  const s = await subject(f);
  const r = await one<{ words: SavedWords | null }>(`SELECT words FROM youtube_words WHERE page_id = $1 AND ${s.column} = $2 AND workspace_id = $3`, [f.pageId, s.id, currentWorkspace()]);
  return r?.words ?? null;
}

/** One answer from the Page's text model, inside YouTube's limits. Says so when the person stopped it. */
async function ask_(pageId: string, settings: Awaited<ReturnType<typeof getPageSettings>>, system: string, prompt: string, stop?: AbortSignal) {
  const provider = await getProvider("YouTube text", settings, pageId);
  let costUsd: number | null = null;
  let model = "";
  let words: Words | null;
  try {
    words = toWords(
      await provider.generateJson({
        system,
        prompt,
        schema: Answer,
        effort: "low",
        quick: true,
        signal: stop,
        onCost: (usd) => {
          if (usd !== null) costUsd = (costUsd ?? 0) + usd;
        },
        onRequest: (r) => {
          if (r) model = r.model;
        },
      }),
    );
  } catch (e) {
    if (stop?.aborted) throw new YouTubeError("Stopped · nothing changed", 499);
    throw e;
  }
  if (stop?.aborted) throw new YouTubeError("Stopped · nothing changed", 499);
  if (!words) throw new AiError("The AI's answer had no title or description. Try again.");
  return { words, model: model || provider.label, costUsd: costUsd as number | null };
}

export async function writeWords(f: WordsFor, ask: WordsRequest, stop?: AbortSignal): Promise<SavedWords> {
  mustBeOpen(409);
  if (!(await getTwin(f.pageId))) throw new YouTubeError("This Page has no YouTube channel.", 409);
  const s = await subject(f);
  const about = s.movie?.description.trim() ?? "";
  if (!ask.text.trim() && !about && !ask.change) throw new YouTubeError("Write a caption or description first.", 400);
  const [page, settings] = await Promise.all([getPage(f.pageId), getPageSettings(f.pageId)]);
  const { system, prompt } = wordsPrompt(
    { title: ask.title, description: about, caption: ask.text, short: s.movie ? s.movie.format === "reel" : null, seconds: s.movie?.durationSec ?? null, change: ask.change, current: ask.current },
    { name: page?.name ?? "", rules: page?.captionRules ?? [], settings },
  );
  const { words, model, costUsd } = await ask_(f.pageId, settings, system, prompt, stop);
  const saved: SavedWords = { ...words, from: { title: ask.title, text: ask.text }, model, costUsd, prompt: `${system}\n\n${prompt}`, ...(ask.follows && { follows: true as const }) };
  // With text of the person's own on the screen (`current`), it only replaces that after they keep it.
  const into = ask.current && !ask.follows ? "next" : "words";
  await q(
    `INSERT INTO youtube_words (workspace_id, page_id, ${s.column}, ${into}) VALUES ($1, $2, $3, $4)
     ON CONFLICT (page_id, ${s.column}) WHERE ${s.column} IS NOT NULL DO UPDATE SET ${into} = EXCLUDED.${into}, ${into === "words" ? "next = NULL, " : ""}updated_at = now()`,
    [currentWorkspace(), f.pageId, s.id, JSON.stringify(saved)],
  );
  return saved;
}

/** The person kept the changed version. */
export async function keepWords(f: WordsFor): Promise<void> {
  const s = await subject(f);
  const r = await q(`UPDATE youtube_words SET words = next, next = NULL, updated_at = now() WHERE page_id = $1 AND ${s.column} = $2 AND workspace_id = $3 AND next IS NOT NULL RETURNING id`, [f.pageId, s.id, currentWorkspace()]);
  if (!r.length) throw new YouTubeError("There is no new version to keep.", 409);
}

/** Whether the video uses the movie's own words on YouTube, or the ones kept here. Nothing to remember where none are kept. */
export async function followWords(f: WordsFor, follows: boolean): Promise<void> {
  const s = await subject(f);
  await q(
    `UPDATE youtube_words SET words = CASE WHEN $4 THEN words || '{"follows": true}'::jsonb ELSE words - 'follows' END, next = NULL, updated_at = now()
     WHERE page_id = $1 AND ${s.column} = $2 AND workspace_id = $3 AND words IS NOT NULL`,
    [f.pageId, s.id, currentWorkspace(), follows],
  );
}

/**
 * Whether a movie's video takes the movie's own words to YouTube (Figma 107): the Page has a channel, and YouTube has
 * no words of its own for this movie. Only then are tags written with the movie's words.
 */
export async function followsMovie(pageId: string, movieId: string): Promise<boolean> {
  if (!youtubeOpen() || !(await getTwin(pageId))) return false;
  const r = await one<{ words: SavedWords | null }>("SELECT words FROM youtube_words WHERE page_id = $1 AND batch_id = $2 AND workspace_id = $3", [pageId, movieId, currentWorkspace()]);
  return !r?.words || r.words.follows === true;
}

/** The tags and titles written in the same call as a movie's words. Never replaces words YouTube has of its own. */
export async function keepMovieWords(pageId: string, movieId: string, w: Omit<SavedWords, "follows">): Promise<SavedWords | null> {
  if (!(await followsMovie(pageId, movieId))) return null;
  const saved: SavedWords = { ...w, follows: true };
  await q(
    `INSERT INTO youtube_words (workspace_id, page_id, batch_id, words) VALUES ($1, $2, $3, $4)
     ON CONFLICT (page_id, batch_id) WHERE batch_id IS NOT NULL DO UPDATE SET words = EXCLUDED.words, next = NULL, updated_at = now()`,
    [currentWorkspace(), pageId, movieId, JSON.stringify(saved)],
  );
  return saved;
}

/** What a video on the channel says now, and what its owner adds about it. */
export interface RewriteAsk {
  title: string;
  /** Without its hashtags. */
  description: string;
  hashtags: string[];
  tags: string[];
  tell?: string;
}
export interface Rewritten extends Words {
  model: string;
  costUsd: number | null;
  prompt: string;
}
const REWRITE = "Rewrite the title, description, hashtags and tags so the right people find this video in search. Rewrite all four; keep every fact that is in them and add none.";

/**
 * AI's rewrite of a channel video's words for search (Figma 96). A draft for the edit drawer: nothing is kept here and
 * nothing changes on YouTube. The model reads the words, never the video, so what the person tells it counts as fact.
 */
export async function rewriteWords(pageId: string, movie: { description: string; short: boolean; seconds: number | null } | null, ask: RewriteAsk, stop?: AbortSignal): Promise<Rewritten> {
  mustBeOpen(409);
  const [page, settings] = await Promise.all([getPage(pageId), getPageSettings(pageId)]);
  const { system, prompt } = wordsPrompt(
    { title: ask.title, description: movie?.description.trim() ?? "", caption: "", short: movie ? movie.short : null, seconds: movie?.seconds ?? null, change: REWRITE, told: ask.tell, current: { title: ask.title, description: ask.description, hashtags: ask.hashtags, tags: ask.tags } },
    { name: page?.name ?? "", rules: page?.captionRules ?? [], settings },
  );
  const { words, model, costUsd } = await ask_(pageId, settings, system, prompt, stop);
  return { ...words, model, costUsd, prompt: `${system}\n\n${prompt}` };
}
