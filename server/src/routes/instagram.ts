import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner, throttle } from "../auth.js";
import { config } from "../config.js";
import { getPage } from "../facebook/pages.js";
import { instagramOpen } from "../instagram/access.js";
import { getBatch } from "../batches/repository.js";
import { getAccount, link, LinkError, lookUp, refresh, saveSettings, unlink } from "../instagram/account.js";
import { cancelCopy, getCopy, retryCopy, waitingPosts } from "../instagram/plan.js";
import { copiesOn, dropFile, facebookCopy, finishFile, laterState, sendLater, startFile, uploadsNow } from "../instagram/later.js";
import { accountPosts, deletePost, missingPermissions, playPost, postDetails, setComments } from "../instagram/library.js";
import { changeCopy, plannedPosts } from "../instagram/schedule.js";
import { suggestSlots } from "../analytics/stats.js";
import { timezoneFor } from "../pageSettings.js";
import { releaseCopy, sweepFiles } from "../instagram/post.js";
import { dropCaption, keepCaption, savedCaption, writeCaption } from "../instagram/captions.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";
import { InstagramAskSchema } from "./instagramAsk.js";

/** A Page's Instagram account, its automatic sync, each video's copy there, and the posts on it. Super admin only, like the Page's token and its YouTube channel (role table in DEPLOY.md). */

const Id = z.object({ id: z.string().min(1).max(120) });
const AccountId = z.string().regex(/^\d{5,30}$/, "Invalid account id");

const At = z.iso.datetime({ offset: true });
/** What may change until its time comes: its words, its time, or `publishAt: null` to send it now. */
const Change = InstagramAskSchema.omit({ accountId: true }).partial().extend({ publishAt: At.nullable().optional() }).strict();

export async function instagramRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        return errorReply(reply, error instanceof LinkError ? new HttpError(409, error.message) : error);
      }
    };
  const pageOf = async (req: FastifyRequest) => {
    const user = requireOwner(req);
    const page = await getPage(parse(Id, req.params).id);
    if (!page) throw new HttpError(404, "Page not found.");
    return { user, pageId: page.id };
  };
  const mustBeOpen = () => {
    if (!instagramOpen()) throw new HttpError(503, "Instagram isn't switched on for this workspace.");
  };
  const state = async (pageId: string) => ({ on: instagramOpen(), policies: config.instagram.policies, account: await getAccount(pageId), waiting: await waitingPosts(pageId) });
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

  // What is stored. Asks Facebook nothing.
  app.get(
    "/api/pages/:id/instagram",
    route(async (req) => state((await pageOf(req)).pageId)),
  );

  /** Asks Facebook which account the Page has. A linked account is refreshed; otherwise nothing is stored. */
  app.post(
    "/api/pages/:id/instagram/check",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      mustBeOpen();
      await throttle(`instagram-check:${user.id}`, 30, 60);
      const account = await getAccount(pageId);
      const found = account ? await refresh(pageId) : await lookUp(pageId);
      return { ...(await state(pageId)), found, missing: found.outcome === "found" ? await missingPermissions(pageId) : [] };
    }),
  );

  // The yes: links the account that was shown, by its id.
  app.post(
    "/api/pages/:id/instagram/connect",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      mustBeOpen();
      const { accountId } = parse(z.object({ accountId: AccountId }).strict(), req.body);
      await throttle(`instagram-connect:${user.id}`, 20, 60);
      await link(user.id, pageId, accountId);
      return state(pageId);
    }),
  );

  app.put(
    "/api/pages/:id/instagram",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      const { accountId, agreed, ...s } = parse(z.object({ accountId: AccountId, aiGenerated: z.boolean(), autoSync: z.boolean(), agreed: z.boolean().optional() }).strict(), req.body);
      // The screen sends this only from the button under the words that say what will happen.
      if (s.autoSync && !agreed) throw new HttpError(400, "Agree to automatic sync first.");
      await saveSettings(user.id, pageId, accountId, s);
      return state(pageId);
    }),
  );

  // Always works, also while Instagram is switched off.
  app.delete(
    "/api/pages/:id/instagram",
    route(async (req) => {
      const { pageId } = await pageOf(req);
      await unlink(pageId);
      await sweepFiles().catch((e: unknown) => req.log.warn(e));
      return state(pageId);
    }),
  );

  // ---- What is on the account (Content › Published › Instagram). Read from Instagram each time. ----
  const POSTS = "/api/pages/:id/instagram/posts";
  const postOf = async (req: FastifyRequest) => {
    const { pageId } = await pageOf(req);
    return [pageId, parse(z.object({ id: z.string(), postId: z.string().regex(/^\d{1,40}$/) }), req.params).postId] as const;
  };
  app.get(
    POSTS,
    route(async (req) => {
      const { pageId } = await pageOf(req);
      return accountPosts(pageId, parse(z.object({ cursor: z.string().max(1000).optional() }), req.query).cursor);
    }),
  );
  app.get(
    `${POSTS}/:postId`,
    route(async (req) => postDetails(...(await postOf(req)))),
  );
  app.get(
    `${POSTS}/:postId/play`,
    route(async (req, reply) => {
      reply.header("cache-control", "no-store");
      return playPost(...(await postOf(req)));
    }),
  );
  app.put(
    `${POSTS}/:postId/comments`,
    route(async (req) => setComments(...(await postOf(req)), parse(z.object({ on: z.boolean() }).strict(), req.body).on)),
  );
  // The button that sends this names what goes.
  app.delete(
    `${POSTS}/:postId`,
    route(async (req) => {
      await deletePost(...(await postOf(req)));
      return { ok: true };
    }),
  );

  // ---- One movie's copy ----
  app.get(
    "/api/batches/:id/instagram",
    route(async (req) => ({ copy: await getCopy(await movieOf(req)) })),
  );
  // A Reel for Instagram alone, while it waits for its time.
  app.put(
    "/api/batches/:id/instagram",
    route(async (req) => {
      const id = await movieOf(req);
      await changeCopy(id, parse(Change, req.body));
      return { copy: await getCopy(id) };
    }),
  );
  app.post(
    "/api/batches/:id/instagram/retry",
    route(async (req) => {
      const id = await movieOf(req);
      await retryCopy(id);
      return { copy: await getCopy(id) };
    }),
  );
  // Always works, also while Instagram is switched off.
  app.delete(
    "/api/batches/:id/instagram",
    route(async (req) => {
      const id = await movieOf(req);
      await cancelCopy(id);
      await releaseCopy(id);
      await sweepFiles().catch((e: unknown) => req.log.warn(e));
      return { copy: await getCopy(id) };
    }),
  );

  // ---- A caption by AI, for a video that isn't on Instagram yet: a movie here, or any video on the Page ----
  const CAPTION = "/api/pages/:id/instagram/caption";
  const Which = { movie: z.string().min(1).max(120).optional(), video: z.string().regex(/^\d{1,40}$/).optional() };
  const captionFor = async (req: FastifyRequest, w: { movie?: string; video?: string }) => {
    const { pageId } = await pageOf(req);
    if (!w.movie === !w.video) throw new HttpError(400, "Name one movie or video.");
    return w.movie ? { pageId, movieId: w.movie } : { pageId, videoId: w.video! };
  };
  app.get(
    CAPTION,
    // Not strict: the host adds a field of its own to the query in production.
    route(async (req) => (requireOwner(req), { caption: await savedCaption(await captionFor(req, parse(z.object(Which), req.query))) })),
  );
  app.post(
    CAPTION,
    route(async (req, reply) => {
      const { id: userId } = requireOwner(req);
      const { movie, video, ...ask } = parse(
        z.object({ ...Which, title: z.string().max(1000), text: z.string().max(20_000), change: z.string().trim().max(500).optional(), current: z.string().max(20_000).optional() }).strict(),
        req.body,
      );
      const f = await captionFor(req, { movie, video });
      await throttle(`instagram-caption:${userId}`, 60, 60);
      return { caption: await writeCaption(f, ask, stopSignal(req, reply)) };
    }),
  );
  app.post(
    `${CAPTION}/keep`,
    route(async (req) => {
      requireOwner(req);
      await keepCaption(await captionFor(req, parse(z.object(Which).strict(), req.body)));
      return { ok: true };
    }),
  );
  app.delete(
    CAPTION,
    // Not strict: the host adds a field of its own to the query in production.
    route(async (req) => {
      requireOwner(req);
      await dropCaption(await captionFor(req, parse(z.object(Which), req.query)));
      return { ok: true };
    }),
  );

  /** For the progress ring: every Page's Reels at once. */
  app.get(
    "/api/instagram/uploads",
    route(async (req) => {
      requireOwner(req);
      return { uploads: await uploadsNow() };
    }),
  );

  // ---- Any video already on Facebook ----
  app.get(
    "/api/pages/:id/instagram/copies",
    route(async (req) => {
      const { pageId } = await pageOf(req);
      const [account, copies] = await Promise.all([getAccount(pageId), copiesOn(pageId)]);
      return { canSend: instagramOpen() && !!account && !account.needsReconnect, copies };
    }),
  );
  /** Videos that wait for their time on Instagram, for Content › Scheduled. */
  app.get(
    "/api/pages/:id/instagram/scheduled",
    route(async (req) => ({ posts: await plannedPosts((await pageOf(req)).pageId) })),
  );
  // The Page's best times on Facebook: there is no history on Instagram to learn from yet, and the screen says so.
  app.get(
    "/api/pages/:id/instagram/times",
    route(async (req) => {
      const { pageId } = await pageOf(req);
      return suggestSlots(pageId, await timezoneFor(pageId));
    }),
  );
  const VIDEO = "/api/pages/:id/videos/:videoId/instagram";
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
      const { source, file, publishAt, ...ask } = parse(InstagramAskSchema.extend({ source: z.enum(["stored", "facebook", "upload"]), file: z.string().max(400).optional(), publishAt: At.optional() }), req.body);
      await sendLater(v, ask, source, file, publishAt);
      return laterState(v);
    }),
  );
  app.put(
    VIDEO,
    route(async (req) => {
      const v = await videoOf(req);
      await changeCopy(v, parse(Change, req.body));
      return laterState(v);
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
  // Always works, also while Instagram is switched off.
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
