import { AiError, getProvider } from "../ai/providers.js";
import { getBatch } from "../batches/repository.js";
import { one, q } from "../db.js";
import { getPage } from "../facebook/pages.js";
import { getPageSettings } from "../pageSettings.js";
import { currentWorkspace } from "../workspace.js";
import { InstagramError, mustBeOpen } from "./access.js";
import { getAccount } from "./account.js";
import { Answer, captionPrompt, toCaption } from "./captionPrompt.js";

/**
 * AI's caption for a video on its way to Instagram (Figma 102). A suggestion for the form: nothing is posted by it. It is
 * written only when asked, and waits in `next` until the person keeps it.
 */
export type CaptionFor = { pageId: string } & ({ movieId: string } | { videoId: string });
export interface SavedCaption {
  caption: string;
  /** The Facebook caption it was written from, so the form can tell when that changed. */
  from: string;
  model: string;
  costUsd: number | null;
  prompt: string;
}
export interface CaptionRequest {
  title: string;
  /** The Facebook caption. */
  text: string;
  change?: string;
  current?: string;
}

/** The movie behind it, if any: a video posted from here shares its movie's caption. */
async function subject(f: CaptionFor) {
  const movie =
    "movieId" in f
      ? await one<{ id: string }>("SELECT id FROM batches WHERE id = $1 AND page_id = $2 AND workspace_id = $3", [f.movieId, f.pageId, currentWorkspace()])
      : await one<{ id: string }>("SELECT id FROM batches WHERE fb_video_id = $1 AND page_id = $2 AND workspace_id = $3 LIMIT 1", [f.videoId, f.pageId, currentWorkspace()]);
  if ("movieId" in f && !movie) throw new InstagramError("Save the movie's Page first.", 404);
  return movie ? { column: "batch_id" as const, id: movie.id, movie: await getBatch(movie.id) } : { column: "fb_video_id" as const, id: (f as { videoId: string }).videoId, movie: null };
}

export async function savedCaption(f: CaptionFor): Promise<SavedCaption | null> {
  const s = await subject(f);
  const r = await one<{ words: SavedCaption | null }>(`SELECT words FROM instagram_captions WHERE page_id = $1 AND ${s.column} = $2 AND workspace_id = $3`, [f.pageId, s.id, currentWorkspace()]);
  return r?.words ?? null;
}

export async function writeCaption(f: CaptionFor, ask: CaptionRequest, stop?: AbortSignal): Promise<SavedCaption> {
  mustBeOpen(409);
  if (!(await getAccount(f.pageId))) throw new InstagramError("This Page has no Instagram account.", 409);
  const s = await subject(f);
  const about = s.movie?.description.trim() ?? "";
  if (!ask.text.trim() && !about && !ask.change) throw new InstagramError("Write a caption or description first.", 400);
  const [page, settings] = await Promise.all([getPage(f.pageId), getPageSettings(f.pageId)]);
  const { system, prompt } = captionPrompt(
    { title: ask.title, description: about, facebookCaption: ask.text, seconds: s.movie?.durationSec ?? null, change: ask.change, current: ask.current },
    { name: page?.name ?? "", rules: page?.captionRules ?? [], settings },
  );
  const provider = await getProvider("Instagram caption", settings, f.pageId);
  const stopped = () => new InstagramError("Stopped · nothing changed", 499);
  let costUsd: number | null = null;
  let model = "";
  let caption: string | null;
  try {
    caption = toCaption(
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
    throw stop?.aborted ? stopped() : e;
  }
  if (stop?.aborted) throw stopped();
  if (!caption) throw new AiError("The AI's answer had no caption. Try again.");
  const saved: SavedCaption = { caption, from: ask.text, model: model || provider.label, costUsd, prompt: `${system}\n\n${prompt}` };
  await q(
    `INSERT INTO instagram_captions (workspace_id, page_id, ${s.column}, next) VALUES ($1, $2, $3, $4)
     ON CONFLICT (page_id, ${s.column}) WHERE ${s.column} IS NOT NULL DO UPDATE SET next = EXCLUDED.next, updated_at = now()`,
    [currentWorkspace(), f.pageId, s.id, JSON.stringify(saved)],
  );
  return saved;
}

/** The person kept the new version. */
export async function keepCaption(f: CaptionFor): Promise<void> {
  const s = await subject(f);
  const r = await q(`UPDATE instagram_captions SET words = next, next = NULL, updated_at = now() WHERE page_id = $1 AND ${s.column} = $2 AND workspace_id = $3 AND next IS NOT NULL RETURNING id`, [f.pageId, s.id, currentWorkspace()]);
  if (!r.length) throw new InstagramError("There is no new version to keep.", 409);
}

/** "Use the shared caption": the video goes up with the movie's own caption again, so nothing is kept for it. */
export async function dropCaption(f: CaptionFor): Promise<void> {
  const s = await subject(f);
  await q(`DELETE FROM instagram_captions WHERE page_id = $1 AND ${s.column} = $2 AND workspace_id = $3`, [f.pageId, s.id, currentWorkspace()]);
}
