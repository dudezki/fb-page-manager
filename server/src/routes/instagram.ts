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
import { releaseCopy, sweepFiles } from "../instagram/post.js";
import { errorReply, HttpError, parse } from "./api.js";
import { InstagramAskSchema } from "./instagramAsk.js";

/** A Page's Instagram account, its automatic sync, each video's copy there, and the posts on it. Super admin only, like the Page's token and its YouTube channel (role table in DEPLOY.md). */

const Id = z.object({ id: z.string().min(1).max(120) });
const AccountId = z.string().regex(/^\d{5,30}$/, "Invalid account id");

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
      const { source, file, ...ask } = parse(InstagramAskSchema.extend({ source: z.enum(["stored", "facebook", "upload"]), file: z.string().max(400).optional() }), req.body);
      await sendLater(v, ask, source, file);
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
