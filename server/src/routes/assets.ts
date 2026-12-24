import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner } from "../auth.js";
import { ASSET_FILTERS, addLooseReference, addToCharacterSet, deleteAsset, assetSetup, dropLooseReference, listAssets, looseReference, useInNewPost } from "../assets/assets.js";
import { ASPECTS } from "../facebook/imageModels.js";
import { getPage } from "../facebook/pages.js";
import { generatePostImage, getCharacter, LIMITS, uploadImage } from "../studio/studio.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";
import { needsPrompt, pickModel, STYLE_IDS } from "./studio.js";
import { HairPickFields } from "../studio/hairPrompt.js";
import { OutfitPickFields } from "../studio/wardrobePrompt.js";
import { MAX_PHOTOS } from "../studio/photoPosts.js";
import { presetId } from "../studio/ownPresets.js";
import { ENVIRONMENT_IDS, MOOD_IDS, PLACE_IDS, SHOT_IDS } from "../studio/presets.js";

/** The Page's image library. Super admin only, like the studio it draws from (see the role table in DEPLOY.md). */
const Params = z.object({ id: z.string().min(1).max(64) });
const AssetParams = z.object({ id: z.string().min(1).max(64), assetId: z.uuid() });
const ListQuery = z.object({
  filter: z.enum(ASSET_FILTERS).default("all"),
  q: z.string().trim().max(100).optional(),
  before: z.iso.datetime({ offset: true }).optional(),
});
const Jpeg = z.object({ jpeg: z.string().min(100).max(4_000_000).regex(/^[A-Za-z0-9+/=]+$/) }).strict();

export async function assetRoutes(app: FastifyInstance) {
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
    const { id } = parse(Params.passthrough(), req.params);
    if (!(await getPage(id))) throw new HttpError(404, "Page not found.");
    return { user, pageId: id };
  };

  app.get(
    "/api/pages/:id/assets",
    route(async (req) => {
      const { pageId } = await ownerPage(req);
      const query = parse(ListQuery, req.query);
      return await listAssets(pageId, { filter: query.filter, search: query.q || undefined, before: query.before });
    }),
  );

  app.post(
    "/api/pages/:id/assets",
    { bodyLimit: 4 * 1024 * 1024 },
    route(async (req) => {
      const { user, pageId } = await ownerPage(req);
      const { jpeg } = parse(Jpeg, req.body);
      const image = await uploadImage({ pageId, userId: user.id, purpose: "post", characterId: null, jpeg: Buffer.from(jpeg, "base64") });
      return { id: image.id };
    }),
  );

  // Generate asset: New Post's image generator, saving straight to the library (Figma 31).
  app.post(
    "/api/pages/:id/assets/generate",
    route(async (req, reply) => {
      const { user, pageId } = await ownerPage(req);
      const body = parse(
        z
          .object({
            characterId: z.uuid().nullable().optional(),
            prompt: z.string().trim().max(LIMITS.prompt),
            style: z.enum(STYLE_IDS),
            shot: presetId(SHOT_IDS).nullable().optional(),
            mood: presetId(MOOD_IDS).nullable().optional(),
            ...OutfitPickFields,
            ...HairPickFields,
            place: presetId(PLACE_IDS).nullable().optional(),
            environment: z.enum(ENVIRONMENT_IDS).nullable().optional(),
            model: z.string().trim().min(1).max(100).optional(),
            aspect: z.enum(ASPECTS),
            clothesId: z.uuid().nullable().optional(),
            backgroundId: z.uuid().nullable().optional(),
          }), // not strict: a tab opened before an update may send fields that are gone
        req.body,
      );
      needsPrompt(body);
      const character = body.characterId ? await getCharacter(body.characterId) : null;
      if (body.characterId && (!character || character.pageId !== pageId)) throw new HttpError(404, "Character not found on this Page.");
      const extra = { clothesId: await looseReference(body.clothesId, pageId), backgroundId: await looseReference(body.backgroundId, pageId) };
      const image = await generatePostImage(
        pageId,
        user.id,
        { character, prompt: body.prompt, style: body.style, shot: body.shot, mood: body.mood, outfit: body.outfit, outfitColour: body.outfitColour, outfitCustom: body.outfitCustom, outfitOccasion: body.outfitOccasion, hair: body.hair, hairColour: body.hairColour, hairBangs: body.hairBangs, place: body.place, environment: body.environment, modelId: await pickModel(body.model), aspect: body.aspect, postId: null, extra },
        stopSignal(req, reply),
      );
      return { image };
    }),
  );

  /** What a photo was made with, to fill Generate asset with (Figma 80). */
  app.get(
    "/api/pages/:id/assets/:assetId/setup",
    route(async (req) => {
      const { pageId } = await ownerPage(req);
      return await assetSetup(parse(AssetParams, req.params).assetId, pageId);
    }),
  );

  app.post(
    "/api/pages/:id/assets/references",
    { bodyLimit: 4 * 1024 * 1024 },
    route(async (req) => {
      const { user, pageId } = await ownerPage(req);
      const { jpeg } = parse(Jpeg, req.body);
      return { id: await addLooseReference(pageId, user.id, Buffer.from(jpeg, "base64")) };
    }),
  );

  app.delete(
    "/api/pages/:id/assets/references/:assetId",
    route(async (req) => {
      const { pageId } = await ownerPage(req);
      await dropLooseReference(parse(AssetParams, req.params).assetId, pageId);
      return { ok: true };
    }),
  );

  app.delete(
    "/api/pages/:id/assets/:assetId",
    route(async (req) => {
      const { pageId } = await ownerPage(req);
      await deleteAsset(parse(AssetParams, req.params).assetId, pageId);
      return { ok: true };
    }),
  );

  app.post(
    "/api/pages/:id/assets/:assetId/new-post",
    route(async (req) => {
      const { user, pageId } = await ownerPage(req);
      return { post: await useInNewPost([parse(AssetParams, req.params).assetId], pageId, user.id) };
    }),
  );

  // Several images, in the order picked, as one post (Figma 34).
  app.post(
    "/api/pages/:id/assets/new-post",
    route(async (req) => {
      const { user, pageId } = await ownerPage(req);
      const { assetIds } = parse(z.object({ assetIds: z.array(z.uuid()).min(1).max(MAX_PHOTOS) }).strict(), req.body);
      return { post: await useInNewPost([...new Set(assetIds)], pageId, user.id) };
    }),
  );

  app.post(
    "/api/pages/:id/assets/:assetId/character-set",
    route(async (req) => {
      const { user, pageId } = await ownerPage(req);
      const { characterId } = parse(z.object({ characterId: z.uuid() }).strict(), req.body);
      return { character: await addToCharacterSet(parse(AssetParams, req.params).assetId, pageId, characterId, user.id) };
    }),
  );
}
