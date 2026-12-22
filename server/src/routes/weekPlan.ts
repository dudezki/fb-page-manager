import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { isValidTimeZone } from "../analytics/time.js";
import { requireOwner } from "../auth.js";
import { getPage } from "../facebook/pages.js";
import { IDEA_LIMITS, isDate, PLAN_DAYS } from "../plan/ideas.js";
import { changeIdea, draftWeek, getWeekPlan, planPrompt, planSetup } from "../plan/weekPlan.js";
import { getPhotoPost } from "../studio/photoPosts.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";

const Week = {
  start: z.string().refine(isDate, "Pick a week."),
  tz: z.string().min(1).max(64).refine(isValidTimeZone, "Unknown time zone"),
};
const PlanBody = z
  .object({ ...Week, posts: z.number().int().min(1).max(PLAN_DAYS), characterId: z.uuid(), steer: z.string().trim().max(IDEA_LIMITS.steer).default("") })
  .strict();
const Uuid = z.object({ id: z.uuid() });

/** Plan a week. Super admin only, like making and scheduling photo posts (role table in DEPLOY.md). */
export async function weekPlanRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        return errorReply(reply, error);
      }
    };
  const ownerPage = async (req: FastifyRequest) => {
    const user = requireOwner(req);
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    if (!(await getPage(id))) throw new HttpError(404, "Page not found.");
    return { user, pageId: id };
  };

  app.get(
    "/api/pages/:id/week-plans/setup",
    route(async (req) => {
      const { pageId } = await ownerPage(req);
      const { start, tz } = parse(z.object(Week), req.query);
      return planSetup(pageId, start, tz);
    }),
  );

  // The exact prompt, to read before spending anything.
  app.post(
    "/api/pages/:id/week-plans/prompt",
    route(async (req) => {
      const { pageId } = await ownerPage(req);
      return { prompt: await planPrompt(pageId, parse(PlanBody, req.body)) };
    }),
  );

  app.post(
    "/api/pages/:id/week-plans",
    route(async (req, reply) => {
      const { user, pageId } = await ownerPage(req);
      return { id: await draftWeek(pageId, user.id, parse(PlanBody, req.body), stopSignal(req, reply)) };
    }),
  );

  app.get(
    "/api/week-plans/:id",
    route(async (req) => {
      requireOwner(req);
      const plan = await getWeekPlan(parse(Uuid, req.params).id);
      if (!plan) throw new HttpError(404, "This week plan no longer exists.");
      return { plan };
    }),
  );

  app.post(
    "/api/photo-posts/:id/idea",
    route(async (req, reply) => {
      requireOwner(req);
      const post = await getPhotoPost(parse(Uuid, req.params).id);
      if (!post) throw new HttpError(404, "Post not found.");
      return { post: await changeIdea(post, stopSignal(req, reply)) };
    }),
  );
}
