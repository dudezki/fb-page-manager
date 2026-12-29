import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner, sessionUser, throttle } from "../auth.js";
import { getBatch } from "../batches/repository.js";
import { config } from "../config.js";
import { getPage } from "../facebook/pages.js";
import { inWorkspace } from "../workspace.js";
import { youtubeOpen } from "../youtube/access.js";
import { confirmChannel, disconnectChannel, dropAttempts, finishConnect, getTwin, otherConnectedPages, pendingChannel, saveTwinSettings, startConnect, type ConnectOutcome } from "../youtube/channels.js";
import { copiesOn, dropFile, facebookCopy, finishFile, laterState, sendLater, startFile, thumbnailOnYouTube, uploadsNow } from "../youtube/later.js";
import { channelNumbers } from "../youtube/analytics.js";
import { rewriteChannelVideoWords, changeChannelVideo, channelVideoDetails, channelVideos, deleteChannelVideo, publishChannelVideoNow, setChannelThumbnail } from "../youtube/library.js";
import { cancelCopy, getCopy, retryCopy } from "../youtube/plan.js";
import { releaseCopy, sweepFiles } from "../youtube/upload.js";
import { followWords, keepWords, savedWords, writeWords } from "../youtube/words.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";
import { ChannelId, Visibility, YouTubeAskSchema } from "./youtubeAsk.js";

/** A Page's YouTube channel and each movie's copy there. Super admin only, like publishing (role table in DEPLOY.md). */

const Id = z.object({ id: z.string().min(1).max(120) });

export async function youtubeRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        return errorReply(reply, error);
      }
    };
  const pageOf = async (req: FastifyRequest) => {
    const user = requireOwner(req);
    const page = await getPage(parse(Id, req.params).id);
    if (!page) throw new HttpError(404, "Page not found.");
    return { user, pageId: page.id };
  };
  /** A video on the Page, posted here or not. */
  const videoOf = async (req: FastifyRequest) => {
    const { pageId } = await pageOf(req);
    return { pageId, videoId: parse(z.object({ id: z.string(), videoId: z.string().regex(/^\d{1,40}$/) }), req.params).videoId };
  };
  const movieOf = async (req: FastifyRequest) => {
    requireOwner(req);
    const b = await getBatch(parse(Id, req.params).id);
    if (!b) throw new HttpError(404, "Batch not found.");
    return b.id;
  };
  const state = async (userId: string, pageId: string) => {
    const [twin, pending, others] = await Promise.all([getTwin(pageId), pendingChannel(userId, pageId), otherConnectedPages(pageId)]);
    const { ref: _, ...channel } = twin ?? { ref: null };
    return { on: youtubeOpen(), asksMore: config.youtube.fullAccess, policies: config.youtube.policies, channel: twin ? channel : null, pending, others };
  };

  app.get(
    "/api/pages/:id/youtube",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      return state(user.id, pageId);
    }),
  );
  app.post(
    "/api/pages/:id/youtube/connect",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      // The screen sends this only from the button under the words and links that say what is agreed to.
      if (!parse(z.object({ agreed: z.boolean().optional() }).strict(), req.body ?? {}).agreed) throw new HttpError(400, "Agree to the terms and the privacy policy first.");
      await throttle(`youtube-connect:${user.id}`, 20, 60);
      return { url: await startConnect(user, pageId) };
    }),
  );

  /**
   * Google sends the browser here. Open to everyone because a session that ended must lead to the sign-in page, not to an
   * error; everything after that needs the same signed-in super admin who started. The address holds a one-time code, so
   * it is kept out of the request log.
   */
  app.get("/api/youtube/callback", { logLevel: "warn" }, async (req, reply) => {
    const go = (pageId: string | null, outcome: ConnectOutcome) => reply.redirect(`/settings${pageId ? `/pages/${encodeURIComponent(pageId)}` : ""}?youtube=${outcome}`, 303);
    const back = z.object({ state: z.string().max(200).optional(), code: z.string().max(2000).optional(), error: z.string().max(200).optional() }).safeParse(req.query);
    try {
      const user = await sessionUser(req);
      if (!user || user.role !== "owner" || !back.success) return go(null, "expired");
      const r = await inWorkspace(user.workspaceId, () => finishConnect(user, back.data));
      return go(r.pageId, r.outcome);
    } catch (error) {
      req.log.error(error);
      return go(null, "failed");
    }
  });

  app.post(
    "/api/pages/:id/youtube/confirm",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      await confirmChannel(user, pageId, parse(z.object({ channelId: ChannelId }).strict(), req.body).channelId);
      return state(user.id, pageId);
    }),
  );
  app.delete(
    "/api/pages/:id/youtube/pending",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      await dropAttempts(user.id, pageId);
      return state(user.id, pageId);
    }),
  );
  app.put(
    "/api/pages/:id/youtube",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      const { channelId, agreed, ...s } = parse(
        z.object({ channelId: ChannelId, visibility: Visibility, madeForKids: z.boolean().nullable(), syntheticMedia: z.boolean().nullable(), autoSync: z.boolean(), agreed: z.boolean().optional() }).strict(),
        req.body,
      );
      // The screen sends this only from the button under the words that say what will happen.
      if (s.autoSync && !agreed) throw new HttpError(400, "Agree to automatic sync first.");
      await saveTwinSettings(user, pageId, channelId, s);
      return state(user.id, pageId);
    }),
  );
  app.delete(
    "/api/pages/:id/youtube",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      const { toldGoogle, movies } = await disconnectChannel(pageId);
      // One that can't be deleted now goes with the daily clean-up.
      for (const m of movies) await releaseCopy(m).catch((e: unknown) => req.log.warn(e));
      await sweepFiles().catch((e: unknown) => req.log.warn(e));
      return { ...(await state(user.id, pageId)), toldGoogle };
    }),
  );

  /** The channel's numbers for Home's YouTube band: totals, and the last 28 days where the channel gave the analytics permission. */
  app.get(
    "/api/pages/:id/youtube/numbers",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      await throttle(`youtube-numbers:${user.id}`, 120, 60);
      return channelNumbers(pageId);
    }),
  );

  /** Every video on the Page's channel, a page at a time, with YouTube's numbers. Reads only; nothing is stored. */
  app.get(
    "/api/pages/:id/youtube/videos",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      // Not strict: the host adds a field of its own to the query in production.
      const { cursor } = parse(z.object({ cursor: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).optional() }), req.query);
      await throttle(`youtube-videos:${user.id}`, 300, 60);
      return channelVideos(pageId, cursor);
    }),
  );

  /** A new thumbnail for any video on the Page's channel. 50 quota units each, so it is throttled like the other one. */
  app.post(
    "/api/pages/:id/youtube/videos/:videoId/thumbnail",
    { bodyLimit: 4 * 1024 * 1024 }, // JPEG as base64; stays under Vercel's 4.5 MB request limit
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      const { videoId } = parse(z.object({ videoId: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/) }), req.params);
      const { jpeg } = parse(z.object({ jpeg: z.string().min(4).max(4_000_000).regex(/^[A-Za-z0-9+/=]+$/) }).strict(), req.body);
      await throttle(`youtube-thumbnail:${user.id}`, 30, 60);
      await setChannelThumbnail(pageId, videoId, Buffer.from(jpeg, "base64"));
      return { ok: true };
    }),
  );

  /**
   * One video on the Page's channel: read its words, change them, or delete it. Changing and deleting need the wider
   * access (`canChange`), cost 50 quota units each, and act on YouTube only; the Facebook post is never touched.
   */
  const CHANNEL_VIDEO = "/api/pages/:id/youtube/videos/:videoId";
  const channelVideoOf = async (req: FastifyRequest) => ({ ...(await pageOf(req)), ...parse(z.object({ videoId: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/, "Invalid video id") }), req.params) });
  app.get(
    CHANNEL_VIDEO,
    route(async (req) => {
      const { user, pageId, videoId } = await channelVideoOf(req);
      await throttle(`youtube-videos:${user.id}`, 300, 60);
      return channelVideoDetails(pageId, videoId);
    }),
  );
  app.put(
    CHANNEL_VIDEO,
    route(async (req) => {
      const { user, pageId, videoId } = await channelVideoOf(req);
      // Tags left out (a tab opened before they could be changed here) keep the ones the video has.
      const to = parse(YouTubeAskSchema.pick({ title: true, description: true, visibility: true }).extend({ tags: YouTubeAskSchema.shape.tags.removeDefault().optional() }).strict(), req.body);
      await throttle(`youtube-change:${user.id}`, 30, 60);
      return changeChannelVideo(pageId, videoId, to);
    }),
  );
  /** Post now, for a video that waits for its time. */
  app.post(
    `${CHANNEL_VIDEO}/publish`,
    route(async (req) => {
      const { user, pageId, videoId } = await channelVideoOf(req);
      await throttle(`youtube-change:${user.id}`, 30, 60);
      await publishChannelVideoNow(pageId, videoId);
      return { ok: true };
    }),
  );
  /** AI's rewrite of the video's words for search: a draft for the drawer. Nothing is kept and nothing changes on YouTube. */
  app.post(
    `${CHANNEL_VIDEO}/words`,
    route(async (req, reply) => {
      const { user, pageId, videoId } = await channelVideoOf(req);
      const ask = parse(
        z
          .object({
            title: z.string().trim().min(1).max(1000),
            description: z.string().max(20_000),
            hashtags: z.array(z.string().max(200)).max(60),
            tags: z.array(z.string().max(200)).max(100),
            tell: z.string().trim().max(500).optional(),
          })
          .strict(),
        req.body,
      );
      await throttle(`youtube-words:${user.id}`, 60, 60);
      return { words: await rewriteChannelVideoWords(pageId, videoId, ask, stopSignal(req, reply)) };
    }),
  );
  app.delete(
    CHANNEL_VIDEO,
    route(async (req) => {
      const { user, pageId, videoId } = await channelVideoOf(req);
      await throttle(`youtube-change:${user.id}`, 30, 60);
      await deleteChannelVideo(pageId, videoId);
      return { ok: true };
    }),
  );

  // ---- Words by AI, for a video that isn't on YouTube yet: a movie here, or any video on the Page ----
  const WORDS = "/api/pages/:id/youtube/words";
  const VideoId = z.string().regex(/^\d{1,40}$/);
  const Which = { movie: z.string().min(1).max(120).optional(), video: VideoId.optional() };
  const wordsFor = async (req: FastifyRequest, w: { movie?: string; video?: string }) => {
    const { pageId } = await pageOf(req);
    if (!w.movie === !w.video) throw new HttpError(400, "Name one movie or video.");
    return w.movie ? { pageId, movieId: w.movie } : { pageId, videoId: w.video! };
  };
  app.get(
    WORDS,
    // Not strict: the host adds a field of its own to the query in production.
    route(async (req) => (requireOwner(req), { words: await savedWords(await wordsFor(req, parse(z.object(Which), req.query))) })),
  );
  app.post(
    WORDS,
    route(async (req, reply) => {
      const { id: userId } = requireOwner(req);
      const { movie, video, ...ask } = parse(
        z
          .object({
            ...Which,
            title: z.string().trim().min(1).max(1000),
            text: z.string().max(20_000),
            change: z.string().trim().max(500).optional(),
            current: z.object({ title: z.string().max(1000), description: z.string().max(20_000), hashtags: z.array(z.string().max(200)).max(60), tags: z.array(z.string().max(200)).max(100) }).strict().optional(),
            follows: z.boolean().optional(),
          })
          .strict(),
        req.body,
      );
      const f = await wordsFor(req, { movie, video });
      await throttle(`youtube-words:${userId}`, 60, 60);
      return { words: await writeWords(f, ask, stopSignal(req, reply)) };
    }),
  );
  app.post(
    `${WORDS}/keep`,
    route(async (req) => {
      requireOwner(req);
      await keepWords(await wordsFor(req, parse(z.object(Which).strict(), req.body)));
      return { ok: true };
    }),
  );
  /** "Own words" and "Use the shared words" on a movie's page: which of the two the kept words are. */
  app.put(
    `${WORDS}/follows`,
    route(async (req) => {
      requireOwner(req);
      const { follows, ...which } = parse(z.object({ ...Which, follows: z.boolean() }).strict(), req.body);
      await followWords(await wordsFor(req, which), follows);
      return { ok: true };
    }),
  );

  // ---- One movie's copy ----
  app.get(
    "/api/batches/:id/youtube",
    route(async (req) => ({ copy: await getCopy(await movieOf(req)) })),
  );
  app.post(
    "/api/batches/:id/youtube/retry",
    route(async (req) => {
      const id = await movieOf(req);
      await retryCopy(id);
      return { copy: await getCopy(id) };
    }),
  );
  app.delete(
    "/api/batches/:id/youtube",
    route(async (req) => {
      const id = await movieOf(req);
      await cancelCopy(id);
      await releaseCopy(id);
      return { copy: await getCopy(id) };
    }),
  );

  /** For the progress ring: every Page's uploads at once. */
  app.get(
    "/api/youtube/uploads",
    route(async (req) => {
      requireOwner(req);
      return { uploads: await uploadsNow() };
    }),
  );

  // ---- Any video already on Facebook ----
  app.get(
    "/api/pages/:id/youtube/copies",
    route(async (req) => {
      const { pageId } = await pageOf(req);
      const [twin, copies] = await Promise.all([getTwin(pageId), copiesOn(pageId)]);
      return { canSend: youtubeOpen() && !!twin && !twin.needsReconnect, reconnect: youtubeOpen() && !!twin?.needsReconnect, copies };
    }),
  );
  const VIDEO = "/api/pages/:id/videos/:videoId/youtube";
  app.get(
    VIDEO,
    route(async (req) => laterState(await videoOf(req))),
  );
  app.get(
    `${VIDEO}/facebook-file`,
    route(async (req) => ({ file: await facebookCopy(await videoOf(req)) })),
  );
  app.post(
    VIDEO,
    route(async (req) => {
      const v = await videoOf(req);
      // `publishAt`: uploaded now as private, and YouTube turns it public then.
      const { source, file, publishAt, ...ask } = parse(YouTubeAskSchema.extend({ source: z.enum(["stored", "facebook", "upload"]), file: z.string().max(400).optional(), publishAt: z.iso.datetime({ offset: true }).optional() }), req.body);
      await sendLater(v, ask, source, file, publishAt);
      return laterState(v);
    }),
  );
  // A new thumbnail for the copy there. Facebook gets it first, in its own request, so this one can be tried again alone.
  app.post(
    `${VIDEO}/thumbnail`,
    { bodyLimit: 4 * 1024 * 1024 }, // JPEG as base64; stays under Vercel's 4.5 MB request limit
    route(async (req) => {
      const { id: userId } = requireOwner(req);
      const v = await videoOf(req);
      const { jpeg } = parse(z.object({ jpeg: z.string().min(4).max(4_000_000).regex(/^[A-Za-z0-9+/=]+$/) }).strict(), req.body);
      await throttle(`youtube-thumbnail:${userId}`, 30, 60);
      await thumbnailOnYouTube(v, Buffer.from(jpeg, "base64"));
      return { ok: true };
    }),
  );
  app.post(
    `${VIDEO}/retry`,
    route(async (req) => {
      const v = await videoOf(req);
      await retryCopy(v);
      return laterState(v);
    }),
  );
  app.delete(
    VIDEO,
    route(async (req) => {
      const v = await videoOf(req);
      const { movie } = await cancelCopy(v);
      if (movie) await releaseCopy(movie);
      await sweepFiles().catch((e: unknown) => req.log.warn(e));
      return laterState(v);
    }),
  );
  app.post(
    `${VIDEO}/file`,
    route(async (req) => startFile(await videoOf(req), parse(z.object({ name: z.string().trim().min(1).max(200), size: z.number().int().positive(), contentType: z.string().max(100) }).strict(), req.body))),
  );
  app.post(
    `${VIDEO}/file/complete`,
    route(async (req) => {
      const v = await videoOf(req);
      const body = parse(z.object({ key: z.string().min(1).max(400), parts: z.array(z.object({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().min(1).max(200) }).strict()).min(1).max(10_000) }).strict(), req.body);
      await finishFile(v, body.key, body.parts);
      return { ok: true };
    }),
  );
  app.post(
    `${VIDEO}/file/drop`,
    route(async (req) => {
      await dropFile(await videoOf(req), parse(z.object({ key: z.string().min(1).max(400) }).strict(), req.body).key);
      return { ok: true };
    }),
  );
}
