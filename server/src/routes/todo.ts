import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner } from "../auth.js";
import { listBatches } from "../batches/repository.js";
import { syncContent } from "../content/sync.js";
import { checkPlace, PLACES, postTo, sayIsSame, TodoError, todoStates, unsay } from "../content/todo.js";
import { getPage } from "../facebook/pages.js";
import { errorReply, HttpError, outward, parse } from "./api.js";

/**
 * Content › To do checked against Facebook, YouTube and Instagram, and posting from its rows (Figma 110, content/todo.ts).
 * Super admin only, like publishing (role table in DEPLOY.md).
 */
const Id = z.object({ id: z.string().min(1).max(120) });
const Place = z.enum(PLACES);

export async function todoRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        // What the check found travels with the refusal, so the screen can show it instead of a bare message.
        if (error instanceof TodoError) return reply.code(error.status).send({ error: error.message, answer: error.answer });
        return errorReply(reply, error);
      }
    };
  const pageOf = async (req: FastifyRequest) => {
    requireOwner(req);
    const page = await getPage(parse(Id, req.params).id);
    if (!page) throw new HttpError(404, "Page not found.");
    return page.id;
  };
  const movieOf = (req: FastifyRequest) => {
    requireOwner(req);
    return parse(Id, req.params).id;
  };

  app.get(
    "/api/pages/:id/todo",
    route(async (req) => {
      const pageId = await pageOf(req);
      return todoStates(pageId, await listBatches());
    }),
  );
  // "Check again": every list of the Page, read now. One platform failing leaves the other two their turn.
  app.post(
    "/api/pages/:id/todo/check",
    route(async (req) => {
      const pageId = await pageOf(req);
      const read = await syncContent(pageId);
      const failed = PLACES.filter((p) => "error" in read[p]);
      return { ...(await todoStates(pageId, await listBatches())), failed };
    }),
  );

  // The first press: reads the platform and answers. Posts nothing.
  app.post(
    "/api/batches/:id/post-check",
    route(async (req) => {
      const { place } = parse(z.object({ place: Place }).strict(), req.body);
      return { answer: await checkPlace(movieOf(req), place) };
    }),
  );
  // The second press: checks again, then posts now.
  app.post(
    "/api/batches/:id/post-to",
    route(async (req) => {
      const body = parse(z.object({ places: z.array(Place).min(1).max(PLACES.length), anyway: z.array(Place).max(PLACES.length).default([]) }).strict(), req.body);
      const r = await postTo(movieOf(req), [...new Set(body.places)], body.anyway);
      return { batch: outward(r.batch), results: r.results };
    }),
  );

  app.put(
    "/api/batches/:id/same-video",
    route(async (req) => {
      const body = parse(z.object({ place: Place, postId: z.string().min(1).max(200) }).strict(), req.body);
      await sayIsSame(movieOf(req), body.place, body.postId);
      return { ok: true };
    }),
  );
  app.delete(
    "/api/batches/:id/same-video/:place",
    route(async (req) => {
      requireOwner(req);
      const p = parse(z.object({ id: Id.shape.id, place: Place }), req.params);
      await unsay(p.id, p.place);
      return { ok: true };
    }),
  );
}
