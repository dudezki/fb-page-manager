import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner, requirePlatformAdmin } from "../auth.js";
import { imageMime } from "../facebook/imageModels.js";
import {
  AttributeFields,
  AttributePatch,
  createAttribute,
  createHair,
  createItem,
  createOutfit,
  generateWardrobeImage,
  HairFields,
  HairPatch,
  ItemFields,
  ItemPatch,
  OutfitFields,
  OutfitPatch,
  lookText,
  readWardrobe,
  SaveOutfit,
  saveOutfit,
  setWardrobeImage,
  updateAttribute,
  updateHair,
  updateItem,
  updateOutfit,
  wardrobeImage,
} from "../studio/wardrobe.js";
import { HairPickFields } from "../studio/hairPrompt.js";
import { OutfitPickFields } from "../studio/wardrobePrompt.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";
import { pickModel } from "./studio.js";

/** The wardrobe catalog. Super admin only, like the photo posts it dresses (see the role table in DEPLOY.md). */
export async function wardrobeRoutes(app: FastifyInstance) {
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
  const Id = z.object({ id: z.string().min(1).max(80) });
  const Pictured = z.object({ type: z.enum(["items", "outfits", "hair"]), id: z.string().min(1).max(80) });
  const isAdmin = (req: FastifyRequest) => requireOwner(req).isPlatformAdmin;
  /** The built-in catalog is every workspace's, so only the platform's admin adds to it. */
  const builtIn = (req: FastifyRequest) => (requirePlatformAdmin(req), req);
  const idOf = (req: FastifyRequest) => parse(Id, req.params).id;

  app.get(
    "/api/wardrobe",
    route(async () => await readWardrobe()),
  );

  /** The exact outfit and hair text a photo would get, or why it can't be drawn. Nothing is generated or spent. */
  app.post(
    "/api/wardrobe/preview",
    route(async (req) => {
      const { character, ...pick } = parse(z.object({ ...OutfitPickFields, ...HairPickFields, character: z.boolean().optional() }).strict(), req.body);
      const { outfit, hair } = await lookText(pick, !!character);
      return { text: outfit, hair };
    }),
  );

  app.post(
    "/api/wardrobe/saved",
    route(async (req) => ({ outfit: await saveOutfit(parse(SaveOutfit, req.body), requireOwner(req).id) })),
  );

  app.post(
    "/api/wardrobe/items",
    route(async (req) => ({ item: await createItem(parse(ItemFields, builtIn(req).body)) })),
  );
  app.patch(
    "/api/wardrobe/items/:id",
    route(async (req) => ({ item: await updateItem(idOf(req), parse(ItemPatch, req.body), isAdmin(req)) })),
  );
  app.post(
    "/api/wardrobe/outfits",
    route(async (req) => ({ outfit: await createOutfit(parse(OutfitFields, builtIn(req).body)) })),
  );
  app.patch(
    "/api/wardrobe/outfits/:id",
    route(async (req) => ({ outfit: await updateOutfit(idOf(req), parse(OutfitPatch, req.body), isAdmin(req)) })),
  );
  app.post(
    "/api/wardrobe/hair",
    route(async (req) => ({ hair: await createHair(parse(HairFields, builtIn(req).body)) })),
  );
  app.patch(
    "/api/wardrobe/hair/:id",
    route(async (req) => ({ hair: await updateHair(idOf(req), parse(HairPatch, req.body), isAdmin(req)) })),
  );
  app.post(
    "/api/wardrobe/attributes",
    route(async (req) => ({ attribute: await createAttribute(parse(AttributeFields, builtIn(req).body)) })),
  );
  app.patch(
    "/api/wardrobe/attributes/:id",
    route(async (req) => ({ attribute: await updateAttribute(idOf(req), parse(AttributePatch, req.body), isAdmin(req)) })),
  );

  app.get(
    "/api/wardrobe/:type/:id/image",
    route(async (req, reply) => {
      const { type, id } = parse(Pictured, req.params);
      const bytes = await wardrobeImage(type, id);
      if (!bytes) throw new HttpError(404, "Image not found.");
      reply.header("content-type", imageMime(bytes) ?? "image/jpeg");
      reply.header("cache-control", "private, max-age=31536000, immutable"); // the address carries a version
      return reply.send(bytes);
    }),
  );
  app.put(
    "/api/wardrobe/:type/:id/image",
    { bodyLimit: 1024 * 1024 },
    route(async (req) => {
      const { type, id } = parse(Pictured, req.params);
      const { jpeg } = parse(z.object({ jpeg: z.string().min(100).max(900_000).regex(/^[A-Za-z0-9+/=]+$/) }).strict(), req.body);
      return { entry: await setWardrobeImage(type, id, Buffer.from(jpeg, "base64"), isAdmin(req)) };
    }),
  );
  app.post(
    "/api/wardrobe/:type/:id/generate-image",
    route(async (req, reply) => {
      const { type, id } = parse(Pictured, req.params);
      const { model } = parse(z.object({ model: z.string().trim().min(1).max(100).optional() }).strict(), req.body);
      return await generateWardrobeImage(type, id, await pickModel(model), isAdmin(req), stopSignal(req, reply));
    }),
  );
}
