import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner } from "../auth.js";
import { getPage } from "../facebook/pages.js";
import { getPageSettings, timezoneFor } from "../pageSettings.js";
import { LIMITS } from "../pageData/facts.js";
import { getPhotoPost } from "../studio/photoPosts.js";
import {
  getIdea,
  getPlan,
  getSuggestion,
  moreIdeas,
  NotesPatch,
  openIdeas,
  openSuggestions,
  PageDataError,
  readProfile,
  saveBio,
  saveNotes,
  setIdeaStatus,
  setSuggestionStatus,
  signals,
  suggestFromInsights,
} from "../pageData/pageData.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";

/**
 * Page data: profile texts, AI suggestions, content plan and the signals behind them. Super admin only, like the
 * rest of the Page's settings (see the role table in DEPLOY.md).
 */
const PageParam = z.object({ id: z.string().min(1).max(64) });
const Uuid = z.object({ id: z.uuid() });

export async function pageDataRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        // errorReply (routes/api.ts) doesn't know this module's error type; map it to the shared one.
        return errorReply(reply, error instanceof PageDataError ? new HttpError(error.status, error.message) : error);
      }
    };

  const ownerPage = async (req: FastifyRequest) => {
    requireOwner(req);
    const { id } = parse(PageParam, req.params);
    const page = await getPage(id);
    if (!page) throw new HttpError(404, "Page not found.");
    return page;
  };

  app.get(
    "/api/pages/:id/page-data",
    route(async (req) => {
      const page = await ownerPage(req);
      const tz = await timezoneFor(page.id);
      const [profile, settings, sig, suggestions, plan, ideas] = await Promise.all([
        readProfile(page.id),
        getPageSettings(page.id),
        signals(page.id, tz),
        openSuggestions(page.id),
        getPlan(page.id),
        openIdeas(page.id),
      ]);
      return {
        profile: profile.profile,
        profileError: profile.error,
        readAt: profile.profile ? new Date().toISOString() : null,
        notes: { persona: settings?.persona ?? "", audience: settings?.audience ?? "" },
        signals: sig,
        suggestions,
        plan,
        ideas,
        limits: LIMITS,
      };
    }),
  );

  app.patch(
    "/api/pages/:id/page-data/notes",
    route(async (req) => {
      const page = await ownerPage(req);
      return { notes: await saveNotes(page.id, parse(NotesPatch, req.body)) };
    }),
  );

  app.post(
    "/api/pages/:id/page-data/bio",
    route(async (req) => {
      const page = await ownerPage(req);
      const { about } = parse(z.object({ about: z.string().trim().max(LIMITS.bio) }).strict(), req.body);
      await saveBio(page.id, about);
      return { about };
    }),
  );

  app.post(
    "/api/pages/:id/page-data/suggest",
    route(async (req, reply) => {
      const page = await ownerPage(req);
      const { provider } = await suggestFromInsights(page.id, page.name, await timezoneFor(page.id), stopSignal(req, reply));
      const [suggestions, plan, ideas] = await Promise.all([openSuggestions(page.id), getPlan(page.id), openIdeas(page.id)]);
      return { provider, suggestions, plan, ideas };
    }),
  );

  app.post(
    "/api/pages/:id/page-data/ideas",
    route(async (req, reply) => {
      const page = await ownerPage(req);
      const r = await moreIdeas(page.id, page.name, await timezoneFor(page.id), stopSignal(req, reply));
      return { ...r, ideas: await openIdeas(page.id) };
    }),
  );

  app.patch(
    "/api/page-data/suggestions/:id",
    route(async (req) => {
      requireOwner(req);
      const s = await getSuggestion(parse(Uuid, req.params).id);
      if (!s) throw new HttpError(404, "Suggestion not found.");
      const { status } = parse(z.object({ status: z.enum(["used", "dismissed"]) }).strict(), req.body);
      await setSuggestionStatus(s.id, status);
      return { ok: true };
    }),
  );

  app.patch(
    "/api/page-data/ideas/:id",
    route(async (req) => {
      requireOwner(req);
      const idea = await getIdea(parse(Uuid, req.params).id);
      if (!idea) throw new HttpError(404, "Idea not found.");
      const body = parse(z.object({ status: z.enum(["used", "dismissed"]), postId: z.uuid().optional() }).strict(), req.body);
      if (body.postId && (await getPhotoPost(body.postId))?.pageId !== idea.pageId) throw new HttpError(404, "Post not found on this Page.");
      await setIdeaStatus(idea.id, body.status, body.postId ?? null);
      return { ok: true };
    }),
  );
}
