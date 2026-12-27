import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AiError, getProvider } from "../ai/providers.js";
import { getPageSettings } from "../pageSettings.js";
import { one, q } from "../db.js";
import { currentWorkspace, pageInWorkspace } from "../workspace.js";
import { GraphError, graphGet, graphPost } from "./graph.js";
import { aspectWords, drawWith, ImageModelError, imageMime, takesReferences, type Aspect } from "./imageModels.js";
import type { ArtworkRefs } from "../studio/artworkReference.js";
import { FRAME_NOTE, referenceNote } from "../studio/referenceNote.js";
import { recordSpend } from "../spend/spend.js";
import { resolveImageModel } from "./imageModelList.js";
import { insightsFor, sum } from "./insights.js";
import { getPageToken } from "./pages.js";
import { playLink } from "./playLink.js";
import { beforeChange, changePicture, type ChangeNote } from "./thumbnailResults.js";
import { chosenThumbnail, THUMBNAILS, thumbnailOf, type RemoteThumbnail } from "./sharpThumbnail.js";

/**
 * Thumbnails for videos already on the Page: list them straight from Facebook (so old videos are
 * included, not only the synced 90 days), pick one of Facebook's auto-generated frames, or generate
 * cinematic artwork with a chosen image model through Vercel AI Gateway. Nothing reaches Facebook until the owner
 * approves it.
 */

export class ThumbError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

const ARTWORK_PER_DAY = 20; // per Page, across all image models; the super admin is exempt
const PAGE_SIZE = 25;
export const FIELDS = "id,title,description,created_time,length,permalink_url,picture";

export type VideoKind = "video" | "reel";
export interface PageVideo {
  id: string;
  kind: VideoKind;
  title: string | null;
  description: string | null;
  createdAt: string | null;
  lengthSec: number | null;
  permalink: string | null;
  thumbnail: string | null;
  /** Whether Facebook offered a file to play: null when the list could not be asked. */
  playable: boolean | null;
}

export interface Remote {
  id: string;
  title?: string;
  description?: string;
  created_time?: string;
  length?: number;
  permalink_url?: string;
  picture?: string;
  source?: string;
  thumbnails?: { data?: RemoteThumbnail[] };
}

export const toVideo = (r: Remote, kind: VideoKind, asked = false): PageVideo => ({
  playable: asked ? playLink(r.source) !== null : null,
  id: r.id,
  kind,
  title: r.title?.trim() || null,
  description: r.description?.trim() || null,
  createdAt: r.created_time ?? null,
  lengthSec: r.length ?? null,
  permalink: r.permalink_url ? (r.permalink_url.startsWith("http") ? r.permalink_url : `https://www.facebook.com${r.permalink_url}`) : null,
  thumbnail: chosenThumbnail(r.thumbnails)?.uri ?? r.picture ?? null,
});

export async function tokenFor(pageId: string) {
  const token = await getPageToken(pageId);
  if (!token) throw new ThumbError("This Page has no token yet. Connect it in Settings.", 409);
  return token;
}

/** Facebook has no such video: deleted or taken down. It answers a 400 for those, not a 404. */
const gone = (e: unknown) => e instanceof GraphError && (e.httpStatus === 404 || (e.code === 100 && e.subcode === 33));
export const friendly = (e: unknown) => (e instanceof GraphError ? e.friendly : e instanceof Error ? e.message : String(e));

/** One page of the Page's videos or Reels, newest first, with a cursor for the next page. */
export async function listPageVideos(pageId: string, kind: VideoKind, after?: string) {
  const token = await tokenFor(pageId);
  const edge = kind === "reel" ? `${pageId}/video_reels` : `${pageId}/videos`;
  type ListRes = { data: Remote[]; paging?: { cursors?: { after?: string }; next?: string } };
  // Some edges reject a field list, so each try asks for less: the full-size thumbnails, then the play link, then only
  // the basics, then ids alone. The play link is only read to know whether a video can be played; it is asked for again
  // on play, because it expires. When it could not be asked, every video offers play.
  const tries = [`${FIELDS},source,${THUMBNAILS}`, `${FIELDS},source`, FIELDS, undefined];
  for (const [i, fields] of tries.entries()) {
    try {
      const res = await graphGet<ListRes>(edge, token, { fields, limit: PAGE_SIZE, after });
      if (!fields) res.data = await Promise.all(res.data.map((d) => graphGet<Remote>(d.id, token, { fields: FIELDS }).catch(() => d)));
      const sharp = res.data.filter((r) => chosenThumbnail(r.thumbnails)).length;
      console.info(`video-list ${kind}: ${sharp} of ${res.data.length} with a full-size thumbnail, try ${i + 1}`); // no ids: just enough to spot a refusal
      return { videos: res.data.map((r) => toVideo(r, kind, i < 2)), next: res.paging?.next ? (res.paging.cursors?.after ?? null) : null };
    } catch (e) {
      // 100 is a refused field; 1 is what Facebook answers when a list is too much to put together, so only the first try gets it.
      const askLess = e instanceof GraphError && (e.code === 100 || (i === 0 && e.code === 1));
      if (!askLess || i === tries.length - 1) throw new ThumbError(friendly(e), 502);
    }
  }
  throw new ThumbError("Facebook didn't return the videos. Try again.", 502);
}

export interface VideoStats {
  views: number | null;
  reactions: number | null;
}
// The same insight metrics the daily sync reads. Facebook files many long Page videos as Reels too, and those only
// answer to the Reel names, whichever tab lists them; so every video is asked for both, Reel names first.
const VIEW_METRICS = ["blue_reels_play_count", "total_video_views"];
const REACTION_METRICS = ["post_video_likes_by_reaction_type", "total_video_reactions_by_type_total"];
const STATS_AT_ONCE = 8;

/** The first metric Facebook gave a number for. */
const firstOf = (m: Record<string, Parameters<typeof sum>[0]>, names: string[]) => {
  for (const n of names) {
    const v = sum(m[n]);
    if (v !== null) return v;
  }
  return null;
};

/**
 * Lifetime views and reactions for the listed videos, read live so videos older than the synced 90 days are covered.
 * The Page's own token is used, so it can only read its own videos. A video Facebook has no numbers for
 * (too new, or the token lacks read_insights) comes back as nulls instead of failing the rest.
 */
export async function videoStats(pageId: string, kind: VideoKind, ids: string[]): Promise<Record<string, VideoStats>> {
  const token = await tokenFor(pageId);
  const out: Record<string, VideoStats> = {};
  try {
    for (let i = 0; i < ids.length; i += STATS_AT_ONCE) {
      await Promise.all(
        ids.slice(i, i + STATS_AT_ONCE).map(async (id) => {
          const m = await insightsFor(id, token, [...VIEW_METRICS, ...REACTION_METRICS]);
          out[id] = { views: firstOf(m, VIEW_METRICS), reactions: firstOf(m, REACTION_METRICS) };
        }),
      );
    }
  } catch (e) {
    throw new ThumbError(friendly(e), 502); // token or rate-limit trouble; anything else is already a null
  }
  const filled = Object.values(out).filter((s) => s.views !== null || s.reactions !== null).length;
  console.info(`video-stats ${kind}: ${filled} of ${ids.length} with numbers`); // no ids or counts: just enough to spot an empty answer
  return out;
}

/** Confirms the video belongs to this Page before anything is read or changed. */
export async function videoOnPage(pageId: string, videoId: string, token: string): Promise<Remote> {
  try {
    const v = await graphGet<Remote & { from?: { id: string } }>(videoId, token, { fields: `${FIELDS},from` });
    if (v.from?.id && v.from.id !== pageId) throw new ThumbError("That video belongs to a different Page.", 404);
    return v;
  } catch (e) {
    if (e instanceof ThumbError) throw e;
    throw new ThumbError(friendly(e), gone(e) ? 404 : 502);
  }
}

/** The video is there, but Facebook gives no file for it. */
export const NO_FILE = "Facebook didn't give a file to play for this video.";
/** A fresh link to play one of the Page's videos. Facebook's links expire, so this is asked for on each play. */
export async function videoPlayLink(pageId: string, videoId: string): Promise<string> {
  const token = await tokenFor(pageId);
  let v: { source?: string; from?: { id: string } };
  try {
    v = await graphGet<{ source?: string; from?: { id: string } }>(videoId, token, { fields: "source,from" });
  } catch (e) {
    throw new ThumbError(friendly(e), gone(e) ? 404 : 502, { cause: e });
  }
  if (v.from?.id && v.from.id !== pageId) throw new ThumbError("That video belongs to a different Page.", 404);
  const url = playLink(v.source);
  if (!url) throw new ThumbError(NO_FILE, 404);
  return url;
}

export interface Frame {
  id: string;
  uri: string;
  width: number | null;
  height: number | null;
  isPreferred: boolean;
}

/** Facebook's auto-generated frames for a video (free). */
export async function listFrames(pageId: string, videoId: string): Promise<Frame[]> {
  const token = await tokenFor(pageId);
  await videoOnPage(pageId, videoId, token);
  try {
    const r = await graphGet<{ data: { id: string; uri: string; width?: number; height?: number; is_preferred?: boolean }[] }>(`${videoId}/thumbnails`, token, {
      fields: "id,uri,width,height,is_preferred",
    });
    return r.data.map((f) => ({ id: f.id, uri: f.uri, width: f.width ?? null, height: f.height ?? null, isPreferred: !!f.is_preferred }));
  } catch (e) {
    throw new ThumbError(friendly(e), 502);
  }
}

/** Uploads an image as the video's preferred thumbnail, notes the change for its result, then returns Facebook's new picture URL. */
async function setPreferred(pageId: string, videoId: string, token: string, image: Blob, filename: string, note: ChangeNote) {
  if (image.size > 10 * 1024 ** 2) throw new ThumbError("Facebook takes thumbnails up to 10 MB; this image is larger.");
  const changed = await beforeChange(pageId, videoId, token);
  const form = new FormData();
  form.set("source", image, filename);
  form.set("is_preferred", "true");
  try {
    await graphPost(`${videoId}/thumbnails`, token, form);
  } catch (e) {
    throw new ThumbError(friendly(e), 502, { cause: e });
  }
  const [{ picture, best }] = await Promise.all([thumbnailOf(videoId, token), changed(image, note)]);
  if (picture) await q("UPDATE posts SET thumbnail_url = $2 WHERE id = $1", [videoId, picture]);
  return best;
}

/** Makes one of Facebook's own frames the thumbnail. The frame is looked up by id, never taken from the request as a URL. */
export async function applyFrame(pageId: string, videoId: string, frameId: string, userId: string) {
  const token = await tokenFor(pageId);
  const frames = await listFrames(pageId, videoId);
  const frame = frames.find((f) => f.id === frameId);
  if (!frame) throw new ThumbError("That frame is no longer available. Reload the frames.", 404);
  const res = await fetch(frame.uri, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new ThumbError("Couldn't download that frame from Facebook. Try another.", 502);
  const img = await res.blob();
  return { thumbnail: await setPreferred(pageId, videoId, token, img, "frame.jpg", { kind: "frame", userId }) };
}

// ---- AI artwork -------------------------------------------------------------------------

const ArtPrompt = z.object({
  prompt: z.string().min(20).max(4000),
  title: z.string().min(2).max(120),
});

const ART_SYSTEM = `You are the key-art director for a Facebook Page that posts AI-generated fantasy films.
Write ONE prompt for an image model to paint the film's thumbnail: a single striking cinematic frame that makes people stop scrolling.
Rules:
- Describe one clear focal subject, the setting, the lighting (dramatic, high contrast), mood and colour palette, and the camera framing.
- Make it read at small sizes: bold silhouette, strong depth, uncluttered background.
- The film title is lettered across the lower third afterwards: keep the lower third darker and calm (ground, shadow, mist) with no faces or key details there, and keep the focal subject in the upper two thirds.
- Do not describe any text, lettering, logos, watermarks or borders yourself.
- When the user gives direction, work it into the picture wherever it doesn't break these rules.
- No real people, celebrities or recognizable copyrighted characters; invent original characters and creatures.
- No gore or sexual content.
- Use only what the title and description support; invent tasteful visual details, not plot facts.
Also write "title": the words printed on the thumbnail, like a film poster. 2 to 5 words, at most 32 characters, in the same language as the film's title. Use the film's own title when it is already short; otherwise distil its hook into a punchy title (e.g. "The Summoner's Curse", "Beastbound"). No hashtags, emojis, quotation marks or ending punctuation.
Reply with JSON: {"prompt": "...", "title": "..."}.`;

/** Added when a reference photo goes to the image model. The writer never sees it, so it must not make up a face. */
const ART_REFERENCE = `

A reference photo of the main character goes to the image model with your prompt; you can't see it. So:
- The focal subject is that person. Refer to them only as "the person in the reference photo", with their face clearly visible, unless the user's direction places them otherwise.
- Do not describe or guess their face, hair, skin, eyes, age, gender or build, even when the description of the film does.
- Do describe their clothes, pose, expression and what they are doing, to suit the film. Other characters may still be invented.`;

/** Added when a frame of the film goes to the image model. This writer can't see it, so it writes the look, not the scene. */
const ART_FRAME = `

A frame from the film goes to the image model with your prompt; you can't see it. The poster is that same scene, repainted. So:
- Refer to it only as "the scene in the reference frame" and "the people in the reference frame".
- Do not describe or guess who is in it, what they look like, their clothes or the place, even when the description of the film does, and add no new characters. Only change these when the user's direction asks for it.
- Do describe what makes it a poster: the lighting, mood and colour palette, weather and atmosphere, camera angle and framing.`;

export interface Artwork {
  id: string;
  videoId: string | null;
  prompt: string;
  title: string | null;
  model: string;
  lettered: boolean;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  rating: number | null;
  aspect: Aspect | null;
  /** Images that went with the prompt: a reference photo, a character's, or a video frame. */
  refsUsed: number;
  /** The moment (seconds) of the video frame it was repainted from. */
  frameAt: number | null;
  createdAt: string;
  appliedAt: string | null;
  /** Who generated it (display name only), for comparing drafts. */
  createdByName: string | null;
}

const ART_COLS =
  "id, video_id, prompt, title, model, lettered, tokens_in, tokens_out, cost_usd, rating, aspect, refs_used, frame_at, created_at, applied_at, " +
  "(SELECT nullif(u.name, '') FROM users u WHERE u.id = video_artwork.created_by) AS created_by_name";

/** Poster title from the model: strip hashtags, emoji-like symbols, quotes and trailing punctuation; cap at a word boundary. */
export const MAX_ART_TITLE = 60;
export const MAX_ART_INSTRUCTIONS = 600;
export interface ArtDirection {
  title?: string;
  instructions?: string;
}
/** The person's own poster title: kept as typed apart from quotes and stray spaces, which would break the lettering request. */
const posterTitle = (raw: string) => raw.replace(/["“”«»]/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_ART_TITLE);

function cleanTitle(raw: string) {
  let t = raw.replace(/#[\p{L}\p{N}_]+/gu, "").replace(/[\p{Extended_Pictographic}"“”«»]/gu, "").replace(/\s+/g, " ").trim().replace(/[.!,;:]+$/, "");
  if (t.length > 40) t = t.slice(0, 40).replace(/\s+\S*$/, "");
  return t;
}
const artRow = (r: Record<string, unknown>): Artwork => ({
  id: r.id as string,
  videoId: (r.video_id as string | null) ?? null,
  prompt: r.prompt as string,
  title: (r.title as string | null) ?? null,
  model: (r.model as string) ?? "flux-3.1",
  lettered: Boolean(r.lettered),
  tokensIn: (r.tokens_in as number | null) ?? null,
  tokensOut: (r.tokens_out as number | null) ?? null,
  costUsd: r.cost_usd == null ? null : Number(r.cost_usd),
  rating: (r.rating as number | null) ?? null,
  aspect: (r.aspect as Aspect | null) ?? null,
  refsUsed: Number(r.refs_used ?? 0),
  frameAt: r.frame_at == null ? null : Number(r.frame_at),
  createdAt: (r.created_at as Date).toISOString(),
  appliedAt: r.applied_at ? (r.applied_at as Date).toISOString() : null,
  createdByName: (r.created_by_name as string | null) ?? null,
});

/** Writes an art prompt with the configured AI provider, draws it with the chosen model, and stores the draft privately. */
export async function generateArtwork(
  pageId: string,
  videoId: string,
  kind: VideoKind,
  userId: string,
  modelId: string,
  aspect: Aspect = kind === "reel" ? "9:16" : "16:9",
  unlimited = false,
  stop?: AbortSignal,
  direction?: ArtDirection,
  refs?: ArtworkRefs,
): Promise<Artwork> {
  await checkArtworkCap(pageId, unlimited);
  const token = await tokenFor(pageId);
  const v = await videoOnPage(pageId, videoId, token);
  return paint({ pageId, videoId, batchId: null, title: v.title ?? "", description: v.description ?? "", kind, userId, modelId, aspect, direction, refs }, stop);
}

/** The same, for a movie that isn't on Facebook yet: works from its title and description. Counts toward its Page's daily cap. */
/** The same, for a video on the Page's YouTube channel, from the words YouTube has for it. The caller has checked whose video it is. */
export async function generateChannelArtwork(
  v: { pageId: string; youtubeId: string; title: string; description: string; kind: VideoKind },
  userId: string,
  modelId: string,
  aspect: Aspect = v.kind === "reel" ? "9:16" : "16:9",
  unlimited = false,
  stop?: AbortSignal,
  direction?: ArtDirection,
  refs?: ArtworkRefs,
): Promise<Artwork> {
  await checkArtworkCap(v.pageId, unlimited);
  return paint({ pageId: v.pageId, videoId: null, batchId: null, youtubeId: v.youtubeId, title: v.title, description: v.description, kind: v.kind, userId, modelId, aspect, direction, refs }, stop);
}

export async function generateMovieArtwork(
  movie: { id: string; pageId: string; title: string; description: string; kind: VideoKind },
  userId: string,
  modelId: string,
  aspect: Aspect,
  unlimited: boolean,
  stop?: AbortSignal,
  direction?: ArtDirection,
  refs?: ArtworkRefs,
): Promise<Artwork> {
  await checkArtworkCap(movie.pageId, unlimited);
  return paint({ pageId: movie.pageId, videoId: null, batchId: movie.id, title: movie.title, description: movie.description, kind: movie.kind, userId, modelId, aspect, direction, refs }, stop);
}

/**
 * The person pressed Stop (their request was cancelled). Nothing is saved, so it doesn't count toward the daily cap.
 * Once the image model has started, its provider may still bill the image.
 */
const stopped = (painting: boolean) => {
  console.info(`Artwork generation stopped by the user ${painting ? "while the image model was painting" : "before painting started"}; nothing saved.`);
  return new ThumbError(painting ? "Stopped · the model may still bill this image" : "Stopped · nothing saved", 499);
};

async function checkArtworkCap(pageId: string, unlimited: boolean) {
  if (unlimited) return;
  const used = await one<{ n: number }>("SELECT count(*)::int AS n FROM video_artwork WHERE page_id = $1 AND created_at > now() - interval '24 hours'", [pageId]);
  if ((used?.n ?? 0) >= ARTWORK_PER_DAY) throw new ThumbError(`This Page has made ${ARTWORK_PER_DAY} artworks in the last 24 hours, the daily cap. Try again later.`, 429);
}

async function paint(o: {
  pageId: string;
  videoId: string | null;
  batchId: string | null;
  /** A draft for a video on the Page's YouTube channel. */
  youtubeId?: string | null;
  title: string;
  description: string;
  kind: VideoKind;
  userId: string;
  modelId: string;
  aspect: Aspect;
  /** The person's own words for the generator: the title to letter (empty lets the AI pick) and extra direction. */
  direction?: ArtDirection;
  /** Images of the person to show, or the frame to repaint; none lets the AI invent someone. */
  refs?: ArtworkRefs;
}, stop?: AbortSignal): Promise<Artwork> {
  const { modelId, aspect, kind } = o;
  const model = await resolveImageModel(modelId); // refuse a removed model before spending on the prompt
  const refs = o.refs?.images ?? [];
  const frameAt = refs.length ? (o.refs?.frameAt ?? null) : null;
  if (refs.length && !takesReferences(model.saved.gateway, model.saved.api)) 
    throw new ThumbError(frameAt === null ? `${model.label} can't use reference photos. Pick a model that can, or remove the photo.` : `${model.label} can't use a video frame. Pick a model that can.`);
  const provider = await getProvider("Artwork idea", await getPageSettings(o.pageId), o.pageId);
  const ownTitle = posterTitle(o.direction?.title ?? "");
  const notes = (o.direction?.instructions ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_ART_INSTRUCTIONS);
  let prompt: string;
  let artTitle: string;
  try {
    const r = await provider.generateJson({
      system: frameAt !== null ? ART_SYSTEM + ART_FRAME : refs.length ? ART_SYSTEM + ART_REFERENCE : ART_SYSTEM,
      prompt: [
        `Film title: ${o.title.trim() || "(untitled)"}`,
        `Format: ${aspectWords(aspect)} thumbnail for a ${o.youtubeId ? (kind === "reel" ? "YouTube Short" : "YouTube video") : `Facebook ${kind === "reel" ? "Reel" : "video"}`}. Compose for this frame shape: keep the subject and focal point inside it, with room in the lower third for a title.`,
        "Description:",
        o.description.trim().slice(0, 1500) || "(none; work from the title only)",
        ...(notes ? ["Direction from the user:", notes] : []),
      ].join("\n"),
      schema: ArtPrompt,
      effort: "low",
      signal: stop,
    });
    prompt = r.prompt.trim().slice(0, 1800); // long prompts add nothing for FLUX; trim instead of rejecting
    artTitle = ownTitle || cleanTitle(r.title);
  } catch (e) {
    if (stop?.aborted) throw stopped(false);
    throw new ThumbError(e instanceof AiError ? e.message : `Couldn't write the art prompt: ${friendly(e)}`, 502);
  }
  if (stop?.aborted) throw stopped(false);

  // Every model letters the poster title into the image; the person's own direction goes last so it has the final word.
  const lettered = !!artTitle;
  const fullPrompt =
    prompt.replace(/[^.]*\b(no|without)\b[^.]*\b(text|letters|titles?|typography)\b[^.]*\.?/gi, "").trim() +
    (refs.length ? `\n\n${frameAt !== null ? FRAME_NOTE : referenceNote({ character: refs.length })}` : "") +
    (lettered ? `\n\nTypography: letter the film title "${artTitle}" in the lower third as bold, cinematic movie-poster lettering that suits the art (metallic, carved or glowing). Spell it exactly as given, letter for letter. No other text, logos or watermarks anywhere.` : "") +
    (notes ? `\n\nDirection from the user: ${notes}` : "");
  let drawn;
  try {
    drawn = await drawWith({ gateway: model.saved.gateway, api: model.saved.api, ...model.price }, fullPrompt, aspect, model.label, stop, refs, o.pageId);
  } catch (e) {
    if (stop?.aborted) throw stopped(true);
    if (e instanceof ImageModelError) throw new ThumbError(e.message, e.status);
    throw e;
  }
  // Paid for even if the person pressed Stop meanwhile.
  await recordSpend({ feature: "artwork", what: "Movie artwork", model: modelId, pageId: o.pageId, tokensIn: drawn.tokensIn, tokensOut: drawn.tokensOut, costUsd: drawn.costUsd });
  // Drafts live in the database (a few hundred KB each), so artwork doesn't depend on file storage.
  if (stop?.aborted) throw stopped(true);
  const row = await one<Record<string, unknown>>(
    `INSERT INTO video_artwork (id, page_id, video_id, batch_id, image, prompt, title, model, lettered, tokens_in, tokens_out, cost_usd, created_by, aspect, refs_used, frame_at, youtube_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING ${ART_COLS}`,
    [randomUUID(), o.pageId, o.videoId, o.batchId, drawn.image, fullPrompt, artTitle || null, modelId, lettered, drawn.tokensIn, drawn.tokensOut, drawn.costUsd, o.userId, aspect, refs.length, frameAt, o.youtubeId ?? null],
  );
  return artRow(row!);
}

export async function getArtwork(id: string) {
  const r = await one<Record<string, unknown>>(`SELECT ${ART_COLS}, page_id, batch_id, youtube_id FROM video_artwork WHERE id = $1 AND ${pageInWorkspace("$2")}`, [id, currentWorkspace()]);
  return r ? { ...artRow(r), pageId: r.page_id as string, batchId: (r.batch_id as string | null) ?? null, youtubeId: (r.youtube_id as string | null) ?? null } : null;
}

/** The stored JPEG of a draft, or null once it has been cleaned up. */
export async function artworkImage(id: string): Promise<Buffer | null> {
  const r = await one<{ image: Buffer | null }>("SELECT image FROM video_artwork WHERE id = $1", [id]);
  return r?.image ?? null;
}

/**
 * Drafts are kept until the owner deletes them. Deleting drops the image bytes but keeps the row,
 * so its rating still counts in the per-model averages and its history stays.
 */
export async function deleteArtwork(id: string) {
  const r = await q(`UPDATE video_artwork SET image = NULL WHERE id = $1 AND image IS NOT NULL AND ${pageInWorkspace("$2")} RETURNING id`, [id, currentWorkspace()]);
  if (!r.length) throw new ThumbError("Artwork not found.", 404);
}

export async function listArtwork(pageId: string, videoId: string) {
  const rows = await q<Record<string, unknown>>(`SELECT ${ART_COLS} FROM video_artwork WHERE page_id = $1 AND video_id = $2 AND image IS NOT NULL ORDER BY created_at DESC LIMIT 200`, [pageId, videoId]);
  return rows.map(artRow);
}

/** Drafts for a video on the Page's channel, newest first: its own, and those made for the same video on Facebook. */
export async function listChannelArtwork(pageId: string, youtubeId: string, facebookVideoId: string | null) {
  const rows = await q<Record<string, unknown>>(
    `SELECT ${ART_COLS} FROM video_artwork WHERE page_id = $1 AND (youtube_id = $2 OR ($3::text IS NOT NULL AND video_id = $3)) AND image IS NOT NULL ORDER BY created_at DESC LIMIT 200`,
    [pageId, youtubeId, facebookVideoId],
  );
  return rows.map(artRow);
}
/** Marks a channel video's own draft as the one in use there. */
export async function markChannelArtworkUsed(id: string, youtubeId: string) {
  await q("UPDATE video_artwork SET applied_at = now() WHERE id = $1 AND youtube_id = $2", [id, youtubeId]);
}

/** A movie's drafts, newest first. */
export async function listMovieArtwork(batchId: string) {
  const rows = await q<Record<string, unknown>>(`SELECT ${ART_COLS} FROM video_artwork WHERE batch_id = $1 AND image IS NOT NULL ORDER BY created_at DESC LIMIT 200`, [batchId]);
  return rows.map(artRow);
}

/** Marks a movie draft as the one used for its thumbnail. */
export async function markMovieArtworkUsed(batchId: string, artworkId: string) {
  await q("UPDATE video_artwork SET applied_at = now() WHERE id = $1 AND batch_id = $2", [artworkId, batchId]);
}

export const TITLED_MAX_BYTES = 3 * 1024 ** 2;

/** True when the bytes are a plausible JPEG (start and end markers). */
export const isJpeg = (b: Buffer) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;

/**
 * Sends an approved artwork to Facebook as the video's thumbnail. `titled` is the same artwork with the
 * title drawn on it in the browser; without it the plain artwork is used.
 */
export async function applyArtwork(id: string, userId: string, titled?: Buffer) {
  const a = await getArtwork(id);
  if (!a || !a.videoId) throw new ThumbError("Artwork not found.", 404); // movie drafts are applied on the movie page, a channel video's from the channel's list
  if (titled && (!isJpeg(titled) || titled.length > TITLED_MAX_BYTES)) throw new ThumbError("The titled image is not a valid JPEG under 3 MB.");
  const token = await tokenFor(a.pageId);
  const videoId = a.videoId;
  await videoOnPage(a.pageId, videoId, token);
  const bytes = titled ?? (await artworkImage(id));
  if (!bytes) throw new ThumbError("This draft's image was cleaned up. Generate a new one.", 410);
  const thumbnail = await setPreferred(a.pageId, videoId, token, new Blob([new Uint8Array(bytes)], { type: imageMime(bytes) ?? "image/jpeg" }), imageMime(bytes) === "image/png" ? "artwork.png" : "artwork.jpg", { kind: "artwork", userId, artworkId: id });
  await q("UPDATE video_artwork SET applied_at = now() WHERE id = $1", [id]);
  return { thumbnail };
}

/** Sets an uploaded image or a frame of the video (cropped and titled in the browser, sent as JPEG) as the video's thumbnail. */
export async function applyUploaded(pageId: string, videoId: string, jpeg: Buffer, kind: "upload" | "frame" | "frame_text", userId: string) {
  if (!isJpeg(jpeg) || jpeg.length > TITLED_MAX_BYTES) throw new ThumbError("The image is not a valid JPEG under 3 MB.");
  const token = await tokenFor(pageId);
  await videoOnPage(pageId, videoId, token);
  return { thumbnail: await setPreferred(pageId, videoId, token, new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "upload.jpg", { kind, userId }) };
}

/** Uses a finished image as it is, JPEG or PNG, for a file that didn't come through the browser. */
export async function applyImageFile(pageId: string, videoId: string, bytes: Buffer, userId: string) {
  const type = imageMime(bytes);
  if (type !== "image/jpeg" && type !== "image/png") throw new ThumbError("Facebook takes JPEG or PNG thumbnails.", 415);
  const token = await tokenFor(pageId);
  await videoOnPage(pageId, videoId, token);
  return { thumbnail: await setPreferred(pageId, videoId, token, new Blob([new Uint8Array(bytes)], { type }), `upload.${type.split("/")[1]}`, { kind: "upload", userId }) };
}

/** Puts back the thumbnail that a change replaced, from the copy kept then. */
export async function putBackThumbnail(changeId: string, userId: string) {
  const kept = await changePicture(changeId, "before");
  const type = kept && imageMime(kept.image);
  if (!kept || !type) throw new ThumbError("That thumbnail wasn't kept.", 404);
  const token = await tokenFor(kept.pageId);
  await videoOnPage(kept.pageId, kept.videoId, token);
  return { thumbnail: await setPreferred(kept.pageId, kept.videoId, token, new Blob([new Uint8Array(kept.image)], { type }), `earlier.${type.split("/")[1]}`, { kind: "earlier", userId }) };
}

/** Sets (1-5) or clears (null) the owner's star rating on a draft. */
export async function rateArtwork(id: string, rating: number | null): Promise<Artwork> {
  const r = await one<Record<string, unknown>>(`UPDATE video_artwork SET rating = $2 WHERE id = $1 AND ${pageInWorkspace("$3")} RETURNING ${ART_COLS}`, [id, rating, currentWorkspace()]);
  if (!r) throw new ThumbError("Artwork not found.", 404);
  return artRow(r);
}

/** Average star rating and count per image model, across the workspace's Pages: movie artwork and studio images. */
export async function modelRatings(): Promise<Record<string, { average: number; count: number }>> {
  const rows = await q<{ model: string; average: string; count: number }>(
    `SELECT model, avg(rating)::numeric(3,2) AS average, count(*)::int AS count FROM (
       SELECT model, rating FROM video_artwork WHERE rating IS NOT NULL AND ${pageInWorkspace("$1")}
       UNION ALL SELECT model, rating FROM ai_images WHERE rating IS NOT NULL AND model IS NOT NULL AND ${pageInWorkspace("$1")}
     ) r GROUP BY model`,
    [currentWorkspace()],
  );
  return Object.fromEntries(rows.map((r) => [r.model, { average: Number(r.average), count: r.count }]));
}
