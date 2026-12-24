import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner } from "../auth.js";
import { imageMime } from "../facebook/imageModels.js";
import { getPage } from "../facebook/pages.js";
import { changePicture, thumbnailResult, thumbnailResults } from "../facebook/thumbnailResults.js";
import { putBackThumbnail } from "../facebook/thumbnails.js";
import { errorReply, HttpError, parse } from "./api.js";

const Id = z.object({ id: z.uuid() });

/** Thumbnail results (Content › Published): the super admin's only, like changing a posted video's thumbnail (DEPLOY.md). */
export async function thumbnailResultRoutes(app: FastifyInstance) {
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
    "/api/pages/:id/thumbnail-results",
    route(async (req) => {
      requireOwner(req);
      const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
      if (!(await getPage(id))) throw new HttpError(404, "Page not found.");
      return thumbnailResults(id);
    }),
  );

  app.get(
    "/api/thumbnail-changes/:id",
    route(async (req) => {
      requireOwner(req);
      const result = await thumbnailResult(parse(Id, req.params).id);
      if (!result) throw new HttpError(404, "Thumbnail change not found.");
      return result;
    }),
  );

  app.get(
    "/api/thumbnail-changes/:id/:side",
    route(async (req, reply) => {
      requireOwner(req);
      const p = parse(Id.extend({ side: z.enum(["before", "after"]) }), req.params);
      const image = (await changePicture(p.id, p.side))?.image;
      const type = image && imageMime(image);
      if (!image || !type) throw new HttpError(404, "Picture not found.");
      reply.header("content-type", type);
      reply.header("cache-control", "private, max-age=86400"); // a kept picture never changes
      return reply.send(image);
    }),
  );

  /** Sets the thumbnail that this change replaced on Facebook again. It counts as a new change. */
  app.post(
    "/api/thumbnail-changes/:id/put-back",
    route(async (req) => {
      const user = requireOwner(req);
      return putBackThumbnail(parse(Id, req.params).id, user.id);
    }),
  );
}
