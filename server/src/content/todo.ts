import type { Batch } from "../batches/repository.js";
import { getBatch } from "../batches/repository.js";
import { one, q } from "../db.js";
import { getPage } from "../facebook/pages.js";
import { fullCaption, preflight, publish, PublishError } from "../facebook/publish.js";
import { InstagramError, instagramOpen } from "../instagram/access.js";
import { getAccount } from "../instagram/account.js";
import { sendAlone as sendToInstagram, usableThumb } from "../instagram/alone.js";
import { MAY_SEND_AFRESH as INSTAGRAM_AFRESH, unfit, type InstagramAsk } from "../instagram/plan.js";
import { InstagramAskSchema } from "../routes/instagramAsk.js";
import { YouTubeAskSchema } from "../routes/youtubeAsk.js";
import { currentUserId } from "../spend/context.js";
import { currentWorkspace } from "../workspace.js";
import { youtubeOpen } from "../youtube/access.js";
import { getTwin } from "../youtube/channels.js";
import { YouTubeError } from "../youtube/google.js";
import { sendAlone as sendToYouTube } from "../youtube/later.js";
import { MAY_SEND_AFRESH as YOUTUBE_AFRESH, type YouTubeAsk } from "../youtube/plan.js";
import { savedWords } from "../youtube/words.js";
import type { Platform } from "./items.js";
import { looksSame, similarTitle } from "./match.js";
import { readNewest } from "./sync.js";

/**
 * Content › To do, checked against Facebook, YouTube and Instagram, and posted from the row (Figma 110).
 *
 * What a movie's buttons show comes from two sources: what this app sent or was told ("It's the same video"), and what
 * each platform lists as last read (content/items.ts). Pressing a button reads that platform's newest posts again, and
 * posting checks once more, so a video can't go out twice from two tabs or an AI app. The check never posts anything.
 *
 * Super admin only, like publishing (role table in DEPLOY.md).
 */
export const PLACES = ["facebook", "youtube", "instagram"] as const satisfies readonly Platform[];
/** go: not there. done: there. maybe: looks posted, but not from here. sending: on its way. later: has a time. */
export type Mark = "go" | "done" | "maybe" | "sending" | "later";

/** A post on a platform, as last read there, or a movie of this app that is out or has a time. */
export interface Found {
  place: Platform;
  /** The platform's own id; for a movie of this app, its Facebook video, when it has one. */
  id: string | null;
  title: string | null;
  url: string | null;
  durationSec: number | null;
  publishedAt: string | null;
  views: number | null;
}
export interface PlaceState {
  place: Platform;
  mark: Mark;
  /** Where it is, once it is there. */
  url: string | null;
  /** When it went up (done), or goes up (later). */
  at: string | null;
  /** The post it looks like (maybe), or the one it was said to be (done). */
  found: Found | null;
  /** A person said so, rather than this app having sent it. */
  linked: boolean;
  /** The last try from here ended without a post there; it can be sent again. */
  failed: boolean;
}
export interface MovieState {
  /** Only the platforms this movie can go to, in the order the buttons show. Empty while it can't be posted at all. */
  places: PlaceState[];
  /** Why a platform is left out. */
  note: string | null;
}
export interface TodoStates {
  /** When the platforms' lists were last read in full. Null when they never were. */
  checkedAt: string | null;
  /** By movie id. A movie that isn't here has no Page, or isn't waiting to be posted. */
  movies: Record<string, MovieState>;
}

export type Answer =
  | { kind: "clear"; place: Platform; line: string; live: boolean }
  | { kind: "there"; place: Platform; state: PlaceState; live: boolean }
  | { kind: "same"; place: Platform; found: Found; live: boolean }
  | { kind: "similar"; place: Platform; found: Found; live: boolean }
  | { kind: "notReady"; place: Platform; reason: string; live: boolean };

export const isWide = (b: Pick<Batch, "width" | "height">) => !!b.width && !!b.height && b.width > b.height;
const WAITING: Batch["status"][] = ["new", "in_progress", "failed"];
const NAME: Record<Platform, string> = { facebook: "Facebook", youtube: "YouTube", instagram: "Instagram" };

// ---- What is known ------------------------------------------------------------------------------------------

interface Copy extends Found {
  /** The movie it is tied to for certain, when it is. */
  batchId: string | null;
}
interface Known {
  youtube: boolean;
  instagram: boolean;
  copies: Copy[];
  /** This app's own movies of the Page that are out or have a time. */
  movies: Copy[];
  uploads: Map<string, { status: string; url: string | null; publishAt: Date | null; afresh: boolean; alone: boolean; at: Date }>;
  reels: Map<string, { status: string; url: string | null; publishAt: Date | null; afresh: boolean; alone: boolean; at: Date }>;
  links: Map<string, Found>;
}

async function known(pageId: string): Promise<Known> {
  const ws = currentWorkspace();
  const [twin, account, copies, movies, uploads, reels, links] = await Promise.all([
    youtubeOpen() ? getTwin(pageId) : null,
    instagramOpen() ? getAccount(pageId) : null,
    q<{ platform: Platform; external_id: string; title: string | null; permalink: string | null; duration_sec: number | null; published_at: Date | null; views: string | null; batch_id: string | null }>(
      `SELECT c.platform, c.external_id, c.title, c.permalink, c.duration_sec, c.published_at, c.views, i.batch_id
       FROM content_copies c JOIN content_items i ON i.id = c.item_id WHERE c.workspace_id = $1 AND c.page_id = $2 AND c.gone_at IS NULL`,
      [ws, pageId],
    ),
    q<{ id: string; title: string; fb_video_id: string | null; fb_permalink: string | null; duration_sec: number | null; scheduled_for: Date | null; submitted_at: Date | null }>(
      "SELECT id, title, fb_video_id, fb_permalink, duration_sec, scheduled_for, submitted_at FROM batches WHERE workspace_id = $1 AND page_id = $2 AND status IN ('uploading','scheduled','published')",
      [ws, pageId],
    ),
    q<{ batch_id: string; status: string; youtube_id: string | null; publish_at: Date | null; afresh: boolean; alone: boolean; updated_at: Date }>(
      `SELECT u.batch_id, u.status, u.youtube_id, u.publish_at, ${YOUTUBE_AFRESH} AS afresh, u.alone, u.updated_at FROM youtube_uploads u JOIN batches b ON b.id = u.batch_id WHERE u.workspace_id = $1 AND b.page_id = $2`,
      [ws, pageId],
    ),
    q<{ batch_id: string; status: string; permalink: string | null; publish_at: Date | null; afresh: boolean; alone: boolean; updated_at: Date }>(
      `SELECT i.batch_id, i.status, i.permalink, i.publish_at, ${INSTAGRAM_AFRESH} AS afresh, i.alone, i.updated_at FROM instagram_posts i JOIN batches b ON b.id = i.batch_id WHERE i.workspace_id = $1 AND b.page_id = $2`,
      [ws, pageId],
    ),
    q<{ batch_id: string; platform: Platform; external_id: string; title: string | null; permalink: string | null; created_at: Date }>(
      "SELECT l.batch_id, l.platform, l.external_id, l.title, l.permalink, l.created_at FROM content_links l JOIN batches b ON b.id = l.batch_id WHERE l.workspace_id = $1 AND b.page_id = $2",
      [ws, pageId],
    ),
  ]);
  return {
    youtube: !!twin,
    instagram: !!account,
    copies: copies.map((c) => ({ place: c.platform, id: c.external_id, title: c.title, url: c.permalink, durationSec: c.duration_sec, publishedAt: c.published_at?.toISOString() ?? null, views: c.views === null ? null : Number(c.views), batchId: c.batch_id })),
    movies: movies.map((m) => ({ place: "facebook", id: m.fb_video_id, title: m.title, url: m.fb_permalink, durationSec: m.duration_sec, publishedAt: (m.scheduled_for ?? m.submitted_at)?.toISOString() ?? null, views: null, batchId: m.id })),
    uploads: new Map(uploads.map((u) => [u.batch_id, { status: u.status, url: u.youtube_id ? `https://www.youtube.com/watch?v=${encodeURIComponent(u.youtube_id)}` : null, publishAt: u.publish_at, afresh: u.afresh, alone: u.alone, at: u.updated_at }])),
    reels: new Map(reels.map((r) => [r.batch_id, { status: r.status, url: r.permalink, publishAt: r.publish_at, afresh: r.afresh, alone: r.alone, at: r.updated_at }])),
    links: new Map(links.map((l) => [`${l.batch_id}:${l.platform}`, { place: l.platform, id: l.external_id, title: l.title, url: l.permalink, durationSec: null, publishedAt: l.created_at.toISOString(), views: null }])),
  };
}

const found = ({ batchId: _, ...f }: Copy): Found => f;

/** Where one movie stands on one platform. */
function stateOf(b: Batch, place: Platform, k: Known): PlaceState {
  const state = (mark: Mark, more: Partial<PlaceState> = {}): PlaceState => ({ place, mark, url: null, at: null, found: null, linked: false, failed: false, ...more });
  const link = k.links.get(`${b.id}:${place}`);
  // Since when: the post's own date, when the platform still lists it.
  if (link) return state("done", { url: link.url, at: k.copies.find((c) => c.place === place && c.id === link.id)?.publishedAt ?? null, found: link, linked: true });
  // What this app sent, or is sending. A plan that only waited for a Facebook post which never went out counts for nothing.
  const own = place === "youtube" ? k.uploads.get(b.id) : place === "instagram" ? k.reels.get(b.id) : undefined;
  if (own && own.status === "done") return state("done", { url: own.url, at: own.at.toISOString() });
  // One that ended but may have left a video there is not sent again from here: the movie's page has its own way out.
  if (own && own.alone && !own.afresh) {
    const later = own.publishAt && own.publishAt.getTime() > Date.now();
    return state(later ? "later" : "sending", { at: later ? own.publishAt!.toISOString() : null });
  }
  // A copy the platform lists that is tied to this movie for certain.
  const tied = k.copies.find((c) => c.place === place && c.batchId === b.id);
  if (tied) return state("done", { url: tied.url, at: tied.publishedAt, found: found(tied) });
  const twin = k.copies.find((c) => c.place === place && !c.batchId && looksSame(c, b));
  return twin ? state("maybe", { found: found(twin) }) : state("go", { failed: !!own && own.alone });
}

/** The platforms a movie can go to, and why one is left out. None while the movie itself isn't ready. */
function offered(b: Batch, k: Known): { places: Platform[]; note: string | null } {
  if (!b.videoPath || b.issues.some((i) => i.level === "error")) return { places: [], note: null };
  const wide = isWide(b);
  const small = k.instagram ? unfit(b) : null;
  return {
    places: PLACES.filter((p) => (p === "facebook" ? !wide : p === "youtube" ? k.youtube : k.instagram && !small)),
    note: wide ? "Wide: not for Facebook" : small ? "Too long or large for Instagram" : null,
  };
}

/** Every movie of the Page that waits to be posted, with where it already is. */
export async function todoStates(pageId: string, movies: Batch[]): Promise<TodoStates> {
  const [k, sync] = await Promise.all([known(pageId), one<{ synced_at: Date | null }>("SELECT synced_at FROM content_sync WHERE page_id = $1 AND workspace_id = $2", [pageId, currentWorkspace()])]);
  const out: TodoStates["movies"] = {};
  for (const b of movies) {
    if (b.pageId !== pageId || !WAITING.includes(b.status)) continue;
    const { places, note } = offered(b, k);
    out[b.id] = { places: places.map((p) => stateOf(b, p, k)), note };
  }
  return { checkedAt: sync?.synced_at?.toISOString() ?? null, movies: out };
}

// ---- One press: check one platform --------------------------------------------------------------------------

export class TodoError extends Error {
  constructor(
    message: string,
    readonly status = 409,
    /** What the check found, when that is why nothing was posted. */
    readonly answer: Answer | null = null,
  ) {
    super(message);
  }
}

const OPEN_MOVIE = "Open the movie to fix it.";
const VISIBILITY = { public: "Public", unlisted: "Unlisted", private: "Private" } as const;

type Ready = { line: string; youtube?: YouTubeAsk; instagram?: InstagramAsk } | { reason: string };
const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Some details are missing.";

/** What would go out, built from what is saved: the movie's words, and each platform's own answers. */
async function ready(b: Batch, place: Platform): Promise<Ready> {
  const page = await getPage(b.pageId!);
  if (place === "facebook") {
    if (isWide(b)) return { reason: "Wide videos are not posted to Facebook." };
    const { errors } = await preflight(b, null);
    return errors.length ? { reason: errors.join(" ") } : { line: `Goes out now as a ${b.format === "reel" ? "Reel" : "video"} on ${page?.name ?? "the Page"}, with the movie’s caption.` };
  }
  if (place === "youtube") {
    const twin = youtubeOpen() ? await getTwin(b.pageId!) : null;
    if (!twin) return { reason: "This Page has no YouTube channel." };
    if (twin.needsReconnect) return { reason: "YouTube needs to be connected again in Settings." };
    if (twin.madeForKids === null || twin.syntheticMedia === null) return { reason: "Answer YouTube’s two questions (made for kids, AI content) in Settings, or post from the movie’s page." };
    // As on the movie's page: YouTube's own words when it has them, else the movie's title and caption.
    const words = await savedWords({ pageId: b.pageId!, movieId: b.id }).catch(() => null);
    const own = words && !words.follows ? { title: words.title, description: [words.description.trim(), words.hashtags.join(" ")].filter(Boolean).join("\n\n") } : { title: b.title, description: fullCaption(b) };
    const ask = YouTubeAskSchema.safeParse({ channelId: twin.id, ...own, tags: words?.tags ?? [], visibility: twin.visibility, madeForKids: twin.madeForKids, syntheticMedia: twin.syntheticMedia });
    if (!ask.success) return { reason: `${first(ask.error)} ${OPEN_MOVIE}` };
    return { line: `${VISIBILITY[twin.visibility]} · ${twin.madeForKids ? "Made for kids" : "Not made for kids"} · ${twin.syntheticMedia ? "AI label" : "No AI label"}. These are the channel’s saved answers.`, youtube: ask.data };
  }
  const account = instagramOpen() ? await getAccount(b.pageId!) : null;
  if (!account) return { reason: "This Page has no Instagram account." };
  if (account.needsReconnect) return { reason: "The Page needs to be reconnected in Settings before it can post to Instagram." };
  const small = unfit(b);
  if (small) return { reason: small.replace(", so it goes to Facebook only.", ".") };
  if (account.aiGenerated === null) return { reason: "Answer “Made or changed with AI?” for Instagram in Settings, or post from the movie’s page." };
  if (!fullCaption(b)) return { reason: `Write or generate a caption first. ${OPEN_MOVIE}` };
  const ask = InstagramAskSchema.safeParse({ accountId: account.id, caption: fullCaption(b), aiGenerated: account.aiGenerated });
  if (!ask.success) return { reason: `${first(ask.error)} ${OPEN_MOVIE}` };
  return { line: `Goes out now as a Reel on @${account.username}, with the movie’s caption. ${account.aiGenerated ? "AI label on" : "No AI label"}.`, instagram: ask.data };
}

async function movieToPost(id: string): Promise<Batch> {
  const b = await getBatch(id);
  if (!b) throw new TodoError("Batch not found.", 404);
  if (!b.pageId) throw new TodoError("Choose a Page for this movie first.");
  if (!WAITING.includes(b.status)) throw new TodoError(`This movie is already ${b.status}.`);
  return b;
}

/** Looks at one platform now and says whether the movie may go there. Reads; never posts. */
async function look(b: Batch, place: Platform): Promise<{ answer: Answer; ready: Ready }> {
  const pageId = b.pageId!;
  // The platform's newest posts, read now. When that fails the answer rests on the last reading, and says so.
  const live = await readNewest(pageId, place).catch(() => false);
  const k = await known(pageId);
  const state = stateOf(b, place, k);
  const r = await ready(b, place);
  if (state.mark === "done" || state.mark === "sending" || state.mark === "later") return { answer: { kind: "there", place, state, live }, ready: r };
  if ("reason" in r) return { answer: { kind: "notReady", place, reason: r.reason, live }, ready: r };
  if (state.mark === "maybe") return { answer: { kind: "same", place, found: state.found!, live }, ready: r };
  // A similar story, on any of the three or among this app's own movies. The platform asked about comes first.
  const others = [...k.copies, ...k.movies].filter((c) => c.batchId !== b.id && ![...k.links].some(([key, l]) => key.startsWith(`${b.id}:`) && l.place === c.place && l.id === c.id));
  const close = others.filter((c) => similarTitle(c.title, b.title)).sort((x, y) => Number(y.place === place) - Number(x.place === place) || (y.publishedAt ?? "").localeCompare(x.publishedAt ?? ""))[0];
  return { answer: close ? { kind: "similar", place, found: found(close), live } : { kind: "clear", place, line: r.line, live }, ready: r };
}

export async function checkPlace(movieId: string, place: Platform): Promise<Answer> {
  return (await look(await movieToPost(movieId), place)).answer;
}

// ---- The second press: post ---------------------------------------------------------------------------------

export interface PostResult {
  place: Platform;
  ok: boolean;
  error: string | null;
}

/**
 * Posts the movie now to the platforms named, after checking each once more. `anyway`: the platforms where the person
 * saw a video that looks the same, or a similar story, and chose to post regardless. Anything else the check finds
 * stops the whole request before anything goes out.
 */
export async function postTo(movieId: string, places: Platform[], anyway: Platform[]): Promise<{ batch: Batch; results: PostResult[] }> {
  const b = await movieToPost(movieId);
  const asks: { youtube?: YouTubeAsk; instagram?: InstagramAsk } = {};
  for (const place of PLACES.filter((p) => places.includes(p))) {
    const { answer, ready: r } = await look(b, place);
    if (answer.kind === "there") throw new TodoError(`This movie is already on ${NAME[place]}, or on its way.`, 409, answer);
    if (answer.kind === "notReady") throw new TodoError(answer.reason, 409, answer);
    if ((answer.kind === "same" || answer.kind === "similar") && !anyway.includes(place)) throw new TodoError(answer.kind === "same" ? `This looks posted on ${NAME[place]} already.` : "A similar story is already out.", 409, answer);
    if ("youtube" in r) asks.youtube = r.youtube;
    if ("instagram" in r) asks.instagram = r.instagram;
  }
  const results: PostResult[] = [];
  const says = (e: unknown) => (e instanceof PublishError || e instanceof YouTubeError || e instanceof InstagramError ? e.message : null);
  if (places.includes("facebook")) {
    // Together with its Facebook post, as from the movie's page: YouTube and Instagram follow once Facebook has it.
    const posted = await publish(b.id, null, undefined, asks.youtube ?? null, asks.instagram ?? null);
    const failed = posted.status === "failed" ? (posted.error ?? "Posting failed.") : null;
    for (const place of PLACES.filter((p) => places.includes(p))) results.push({ place, ok: !failed, error: failed });
    return { batch: posted, results };
  }
  for (const place of PLACES.filter((p) => places.includes(p))) {
    try {
      if (place === "youtube") await sendToYouTube(b.pageId!, b.id, b.videoPath!, asks.youtube!);
      else await sendToInstagram(b.pageId!, b.id, { file: b.videoPath!, thumb: await usableThumb(b.thumbPath) }, asks.instagram!);
      results.push({ place, ok: true, error: null });
    } catch (e) {
      const message = says(e);
      if (!message) throw e;
      results.push({ place, ok: false, error: message });
    }
  }
  return { batch: (await getBatch(b.id)) ?? b, results };
}

// ---- "It's the same video" ----------------------------------------------------------------------------------

/** Ties the movie to a post the platform lists, so it counts as posted there. Only a post of this Page that is tied to no movie. */
export async function sayIsSame(movieId: string, place: Platform, externalId: string): Promise<void> {
  const b = await movieToPost(movieId);
  const copy = await one<{ title: string | null; permalink: string | null }>(
    `SELECT c.title, c.permalink FROM content_copies c JOIN content_items i ON i.id = c.item_id
     WHERE c.workspace_id = $1 AND c.page_id = $2 AND c.platform = $3 AND c.external_id = $4 AND c.gone_at IS NULL AND i.batch_id IS NULL`,
    [currentWorkspace(), b.pageId, place, externalId],
  );
  if (!copy) throw new TodoError(`That post is no longer on ${NAME[place]}, or belongs to another movie.`, 404);
  await q(
    `INSERT INTO content_links (workspace_id, batch_id, platform, external_id, title, permalink, linked_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (batch_id, platform) DO UPDATE SET external_id = EXCLUDED.external_id, title = EXCLUDED.title, permalink = EXCLUDED.permalink, linked_by = EXCLUDED.linked_by, created_at = now()`,
    [currentWorkspace(), b.id, place, externalId, copy.title, copy.permalink, currentUserId()],
  );
}

/** Takes that back: the movie can be posted there again. */
export async function unsay(movieId: string, place: Platform): Promise<void> {
  if (!(await getBatch(movieId))) throw new TodoError("Batch not found.", 404);
  await q("DELETE FROM content_links WHERE batch_id = $1 AND platform = $2 AND workspace_id = $3", [movieId, place, currentWorkspace()]);
}
