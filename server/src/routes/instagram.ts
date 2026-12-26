import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner, throttle } from "../auth.js";
import { config } from "../config.js";
import { getPage } from "../facebook/pages.js";
import { instagramOpen } from "../instagram/access.js";
import { getAccount, link, LinkError, lookUp, refresh, unlink } from "../instagram/account.js";
import { errorReply, HttpError, parse } from "./api.js";

/** A Page's Instagram account. Super admin only, like the Page's token and its YouTube channel (role table in DEPLOY.md). */

const Id = z.object({ id: z.string().min(1).max(120) });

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
  const state = async (pageId: string) => ({ on: instagramOpen(), policies: config.instagram.policies, account: await getAccount(pageId) });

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
      return { ...(await state(pageId)), found };
    }),
  );

  // The yes: links the account that was shown, by its id.
  app.post(
    "/api/pages/:id/instagram/connect",
    route(async (req) => {
      const { user, pageId } = await pageOf(req);
      mustBeOpen();
      const { accountId } = parse(z.object({ accountId: z.string().regex(/^\d{5,30}$/, "Invalid account id") }).strict(), req.body);
      await throttle(`instagram-connect:${user.id}`, 20, 60);
      await link(user.id, pageId, accountId);
      return state(pageId);
    }),
  );

  // Always works, also while Instagram is switched off.
  app.delete(
    "/api/pages/:id/instagram",
    route(async (req) => {
      const { pageId } = await pageOf(req);
      await unlink(pageId);
      return state(pageId);
    }),
  );
}
