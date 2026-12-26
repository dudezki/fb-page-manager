import { AiError, getProvider } from "../ai/providers.js";
import { getBatch } from "../batches/repository.js";
import { one, q } from "../db.js";
import { getPage } from "../facebook/pages.js";
import { getPageSettings } from "../pageSettings.js";
import { currentWorkspace } from "../workspace.js";
import { mustBeOpen } from "./access.js";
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
}
export interface WordsRequest {
  title: string;
  text: string;
  change?: string;
  current?: Material["current"];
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
  const provider = await getProvider("YouTube text", settings, f.pageId);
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
  const saved: SavedWords = { ...words, from: { title: ask.title, text: ask.text }, model: model || provider.label, costUsd, prompt: `${system}\n\n${prompt}` };
  // With text of the person's own on the screen (`current`), it only replaces that after they keep it.
  const into = ask.current ? "next" : "words";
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
