import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner } from "../auth.js";
import { imageMime } from "../facebook/imageModels.js";
import { getPage } from "../facebook/pages.js";
import { createOwn, OWN_KINDS, OwnFields, ownPresetImage, OwnPatch, readPhoto, updateOwn } from "../studio/ownPresets.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";

const Base64 = (max: number) => z.string().min(100).max(max).regex(/^[A-Za-z0-9+/=]+$/);

/** Photo setup entries made from your own photos (Figma 81). Super admin only, like the photos they set up (see the role table in DEPLOY.md). */
export async function ownPresetRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        requireOwner(req);
        return await fn(req, reply);
      } catch (error) {
        return errorReply(reply, error);
      }
    };

  /** Paid: one text-model call that looks at the photo. Nothing is saved. `pageId`: whose text model and key to use. */
  app.post(
    "/api/own-presets/read",
    { bodyLimit: 2 * 1024 * 1024 },
    route(async (req, reply) => {
      const { kind, jpeg, pageId } = parse(z.object({ kind: z.enum(OWN_KINDS), jpeg: Base64(1_900_000), pageId: z.string().min(1).max(64).nullable() }).strict(), req.body);
      if (pageId && !(await getPage(pageId))) throw new HttpError(404, "Page not found.");
      return await readPhoto(kind, Buffer.from(jpeg, "base64"), pageId, stopSignal(req, reply));
    }),
  );
  app.post(
    "/api/own-presets",
    { bodyLimit: 1024 * 1024 },
    route(async (req) => {
      const { jpeg, ...fields } = parse(OwnFields.extend({ jpeg: Base64(900_000) }), req.body);
      return { entry: await createOwn(fields, Buffer.from(jpeg, "base64"), requireOwner(req).id) };
    }),
  );
  app.patch(
    "/api/own-presets/:kind/:id",
    route(async (req) => {
      const { kind, id } = parse(z.object({ kind: z.enum(OWN_KINDS), id: z.string().min(1).max(80) }), req.params);
      return { entry: await updateOwn(kind, id, parse(OwnPatch, req.body)) };
    }),
  );
  app.get(
    "/api/own-presets/:id/image",
    route(async (req, reply) => {
      const bytes = await ownPresetImage(parse(z.object({ id: z.string().min(1).max(80) }), req.params).id);
      if (!bytes) throw new HttpError(404, "Image not found.");
      reply.header("content-type", imageMime(bytes) ?? "image/jpeg");
      reply.header("cache-control", "private, max-age=31536000, immutable"); // the picture never changes
      return reply.send(bytes);
    }),
  );
}
