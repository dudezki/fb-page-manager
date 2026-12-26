import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner, sessionUser, throttle } from "../auth.js";
import { getBatch } from "../batches/repository.js";
import { config } from "../config.js";
import { getPage } from "../facebook/pages.js";
import { inWorkspace } from "../workspace.js";
import { youtubeOpen } from "../youtube/access.js";
import { confirmChannel, disconnectChannel, dropAttempts, finishConnect, getTwin, otherConnectedPages, pendingChannel, saveTwinSettings, startConnect, type ConnectOutcome } from "../youtube/channels.js";
import { cancelCopy, getCopy, retryCopy } from "../youtube/plan.js";
import { releaseCopy } from "../youtube/upload.js";
import { errorReply, HttpError, parse } from "./api.js";
import { ChannelId, Visibility } from "./youtubeAsk.js";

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
  const movieOf = async (req: FastifyRequest) => {
    requireOwner(req);
    const b = await getBatch(parse(Id, req.params).id);
    if (!b) throw new HttpError(404, "Batch not found.");
    return b.id;
  };
  const state = async (userId: string, pageId: string) => {
    const [twin, pending, others] = await Promise.all([getTwin(pageId), pendingChannel(userId, pageId), otherConnectedPages(pageId)]);
    const { ref: _, ...channel } = twin ?? { ref: null };
    return { on: youtubeOpen(), policies: config.youtube.policies, channel: twin ? channel : null, pending, others };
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
      return { ...(await state(user.id, pageId)), toldGoogle };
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
}
