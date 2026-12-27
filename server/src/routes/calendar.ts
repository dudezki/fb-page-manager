import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { bestTimes } from "../analytics/stats.js";
import { requireOwner, requirePage, requireUser } from "../auth.js";
import { calendarItems } from "../calendar/calendar.js";
import { imageMime } from "../facebook/imageModels.js";
import { getPage } from "../facebook/pages.js";
import { calendarPosts } from "../instagram/schedule.js";
import { timezoneFor } from "../pageSettings.js";
import { getPhotoPost, MAX_PHOTOS, reschedulePost, settleScheduled } from "../studio/photoPosts.js";
import { imageBytes } from "../studio/studio.js";
import { errorReply, HttpError, parse } from "./api.js";

const Time = z.iso.datetime({ offset: true });
const MAX_RANGE_MS = 62 * 24 * 3600_000;

/**
 * The calendar. Everyone sees it for the Pages they can use; only the super admin moves posts, like all scheduling
 * (role table in DEPLOY.md).
 */
export async function calendarRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        return errorReply(reply, error);
      }
    };

  app.get(
    "/api/pages/:id/calendar",
    route(async (req) => {
      const user = requireUser(req);
      const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
      requirePage(user, id);
      if (!(await getPage(id))) throw new HttpError(404, "Page not found.");
      // Not strict: Vercel's rewrite adds its own `path` to every query.
      const query = parse(z.object({ from: Time, to: Time }), req.query);
      const from = new Date(query.from);
      const to = new Date(query.to);
      if (to <= from || to.getTime() - from.getTime() > MAX_RANGE_MS) throw new HttpError(400, "Pick a range of up to two months.");
      // Ask Facebook about posts whose time has passed, without holding the page up if it is slow.
      await Promise.race([settleScheduled(id), new Promise<void>((r) => setTimeout(r, 4_000).unref())]);
      const owner = user.role === "owner";
      const [items, reels, best] = await Promise.all([
        calendarItems(id, from, to),
        owner ? calendarPosts(id, from, to) : [], // Instagram is the super admin's alone
        owner ? timezoneFor(id).then((tz) => bestTimes(id, tz, from, to)) : [],
      ]);
      return { items: [...items, ...reels], best };
    }),
  );

  // Photo-post images are otherwise super admin only; this shows those of a post that is scheduled or posted: its cover,
  // or with `n` another of its photos.
  app.get(
    "/api/calendar/photos/:id/cover",
    route(async (req, reply) => {
      const user = requireUser(req);
      const post = await getPhotoPost(parse(z.object({ id: z.uuid() }), req.params).id);
      if (!post || post.status === "draft" || !post.imageId) throw new HttpError(404, "Image not found.");
      requirePage(user, post.pageId);
      const { n } = parse(z.object({ n: z.coerce.number().int().min(0).max(MAX_PHOTOS - 1).default(0) }), req.query);
      const imageId = n ? post.imageIds[n] : post.imageId;
      const bytes = imageId ? await imageBytes(imageId) : null;
      if (!bytes) throw new HttpError(404, "Image not found.");
      reply.header("content-type", imageMime(bytes) ?? "image/jpeg");
      reply.header("cache-control", "private, max-age=3600");
      return reply.send(bytes);
    }),
  );

  app.post(
    "/api/photo-posts/:id/reschedule",
    route(async (req) => {
      requireOwner(req);
      const post = await getPhotoPost(parse(z.object({ id: z.uuid() }), req.params).id);
      if (!post) throw new HttpError(404, "Post not found.");
      const { scheduledFor } = parse(z.object({ scheduledFor: Time }).strict(), req.body);
      return { post: await reschedulePost(post, new Date(scheduledFor)) };
    }),
  );
}
