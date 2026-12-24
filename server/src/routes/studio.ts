import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner } from "../auth.js";
import { ASPECTS, imageMime } from "../facebook/imageModels.js";
import { imageModelsForPicker } from "../facebook/imageModelList.js";
import { getPage } from "../facebook/pages.js";
import {
  CharacterFields,
  createCharacter,
  deleteCharacter,
  deleteImage,
  draftPersona,
  generateCharacterImage,
  generatePostImage,
  getCharacter,
  getImage,
  imageBytes,
  LIMITS,
  listCharacterImages,
  listCharacters,
  listImagesForPost,
  rateImage,
  setInSet,
  updateCharacter,
  SHOTS,
  STYLES,
  uploadImage,
  captionPrompt, writePhotoCaption,
  type Shot,
  type Style,
} from "../studio/studio.js";
import { photoPostStats } from "../studio/postStats.js";
import { addAssetsToDraft } from "../assets/assets.js";
import { ENVIRONMENT_IDS, ENVIRONMENTS, MOOD_IDS, MOOD_PRESETS, OUTFIT_COLOURS, PLACE_IDS, PLACE_PRESETS, SHOT_IDS as PHOTO_SHOT_IDS, SHOT_PRESETS } from "../studio/presets.js";
import { MAX_PHOTOS, clearDraft, createDraft, removeReference, setReference, deleteDraft, DraftFields, getPhotoPost, listPhotoPosts, postedMeta, publishDraft, cancelSchedule, scheduleDraft, settleScheduled, updateDraft } from "../studio/photoPosts.js";
import { listOwnPresets, presetId } from "../studio/ownPresets.js";
import { suggestSlots } from "../analytics/stats.js";
import { forPlan } from "../spend/context.js";
import { timezoneFor } from "../pageSettings.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";
import { HairPickFields } from "../studio/hairPrompt.js";
import { OutfitPickFields } from "../studio/wardrobePrompt.js";

/**
 * The persona studio: characters and their reference sets, and photo posts. Super admin only, like publishing
 * (see the role table in DEPLOY.md).
 */
const PageParam = z.object({ id: z.string().min(1).max(64) });
const Uuid = z.object({ id: z.uuid() });
const ModelId = z.string().trim().min(1).max(100).optional();
const Jpeg = z.object({
  jpeg: z
    .string()
    .min(100)
    .max(4_000_000)
    .regex(/^[A-Za-z0-9+/=]+$/),
});
const UPLOAD = { bodyLimit: 4 * 1024 * 1024 }; // JPEG as base64; stays under Vercel's 4.5 MB request limit
const SHOT_IDS = Object.keys(SHOTS) as [Shot, ...Shot[]];
export const STYLE_IDS = Object.keys(STYLES) as [Style, ...Style[]];

/** A photo needs a description or a shot preset. */
export function needsPrompt(b: { prompt: string; shot?: string | null }) {
  if (!b.shot && b.prompt.length < 3) throw new HttpError(400, "Describe the photo, or pick a shot.");
}

export const pickModel = async (m: string | undefined) => m ?? (await imageModelsForPicker()).defaultId;

export async function studioRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        return errorReply(reply, error);
      }
    };

  /** The owner and a Page that exists. */
  const ownerPage = async (req: FastifyRequest) => {
    const user = requireOwner(req);
    const { id } = parse(PageParam, req.params);
    if (!(await getPage(id))) throw new HttpError(404, "Page not found.");
    return { user, pageId: id };
  };
  const ownerCharacter = async (req: FastifyRequest) => {
    const user = requireOwner(req);
    const c = await getCharacter(parse(Uuid, req.params).id);
    if (!c) throw new HttpError(404, "Character not found.");
    return { user, c };
  };
  const ownerImage = async (req: FastifyRequest) => {
    requireOwner(req);
    const img = await getImage(parse(Uuid, req.params).id);
    if (!img) throw new HttpError(404, "Image not found.");
    return img;
  };
  /** A character chosen for a post must belong to the same Page. */
  const characterOnPage = async (pageId: string, id: string | null | undefined) => {
    if (!id) return null;
    const c = await getCharacter(id);
    if (!c || c.pageId !== pageId) throw new HttpError(404, "Character not found on this Page.");
    return c;
  };

  // Shot, mood and place presets for post photos, with the line each adds to the prompt. Outfits: /api/wardrobe.
  app.get(
    "/api/image-presets",
    route(async (req) => {
      requireOwner(req);
      const own = await listOwnPresets();
      return {
        shots: [...own.shot, ...SHOT_PRESETS],
        moods: [...own.mood, ...MOOD_PRESETS],
        colours: OUTFIT_COLOURS,
        places: [...own.place, ...PLACE_PRESETS],
        environments: ENVIRONMENTS.map(({ id, label }) => ({ id, label })),
      };
    }),
  );

  // ---- Characters ----
  app.get(
    "/api/pages/:id/characters",
    route(async (req) => ({ characters: await listCharacters((await ownerPage(req)).pageId) })),
  );

  app.post(
    "/api/pages/:id/characters",
    route(async (req) => {
      const { user, pageId } = await ownerPage(req);
      return { character: await createCharacter(pageId, user.id, parse(CharacterFields.strict(), req.body)) };
    }),
  );

  app.post(
    "/api/pages/:id/characters/draft",
    route(async (req, reply) => {
      const { pageId } = await ownerPage(req);
      const body = parse(z.object({ brief: z.string().trim().min(3).max(LIMITS.brief) }).strict(), req.body);
      return { draft: await draftPersona(pageId, body.brief, stopSignal(req, reply)) };
    }),
  );

  app.patch(
    "/api/characters/:id",
    route(async (req) => {
      const { c } = await ownerCharacter(req);
      return { character: await updateCharacter(c.id, parse(CharacterFields.partial().strict(), req.body)) };
    }),
  );

  app.delete(
    "/api/characters/:id",
    route(async (req) => {
      const { c } = await ownerCharacter(req);
      await deleteCharacter(c.id);
      return { ok: true };
    }),
  );

  app.get(
    "/api/characters/:id/images",
    route(async (req) => ({ images: await listCharacterImages((await ownerCharacter(req)).c.id) })),
  );

  app.post(
    "/api/characters/:id/images",
    route(async (req, reply) => {
      const { user, c } = await ownerCharacter(req);
      const body = parse(
        z.object({ shot: z.enum(SHOT_IDS), model: ModelId, aspect: z.enum(ASPECTS), notes: z.string().trim().max(LIMITS.notes).optional() }).strict(),
        req.body,
      );
      const image = await generateCharacterImage(c, user.id, { shot: body.shot, modelId: await pickModel(body.model), aspect: body.aspect, notes: body.notes }, stopSignal(req, reply));
      return { image, character: await getCharacter(c.id) };
    }),
  );

  app.post(
    "/api/characters/:id/uploads",
    UPLOAD,
    route(async (req) => {
      const { user, c } = await ownerCharacter(req);
      const body = parse(Jpeg.strict(), req.body);
      const image = await uploadImage({ pageId: c.pageId, userId: user.id, purpose: "character", characterId: c.id, jpeg: Buffer.from(body.jpeg, "base64") });
      return { image, character: await getCharacter(c.id) };
    }),
  );

  // ---- Images (character and post) ----
  app.get(
    "/api/ai-images/:id/image",
    route(async (req, reply) => {
      const img = await ownerImage(req);
      const bytes = await imageBytes(img.id);
      if (!bytes) throw new HttpError(404, "Image not found.");
      reply.header("content-type", imageMime(bytes) ?? "image/jpeg");
      reply.header("cache-control", "private, max-age=3600");
      return reply.send(bytes);
    }),
  );

  app.patch(
    "/api/ai-images/:id",
    route(async (req) => {
      const img = await ownerImage(req);
      const body = parse(z.object({ inSet: z.boolean(), rating: z.number().int().min(1).max(5).nullable() }).partial().strict(), req.body);
      let out = img;
      if (body.inSet !== undefined) out = { ...out, ...(await setInSet(img.id, body.inSet)) };
      if (body.rating !== undefined) out = { ...out, ...(await rateImage(img.id, body.rating)) };
      return { image: out, character: img.characterId && img.purpose === "character" ? await getCharacter(img.characterId) : null };
    }),
  );

  app.delete(
    "/api/ai-images/:id",
    route(async (req) => {
      const img = await ownerImage(req);
      await deleteImage(img.id);
      return { ok: true, character: img.characterId && img.purpose === "character" ? await getCharacter(img.characterId) : null };
    }),
  );

  // ---- Photo posts: drafts that save as you work, then go out ----
  const ownerPost = async (req: FastifyRequest) => {
    const user = requireOwner(req);
    const post = await getPhotoPost(parse(Uuid, req.params).id);
    if (!post) throw new HttpError(404, "Post not found.");
    return { user, post };
  };
  /** Asks Facebook about scheduled posts whose time has passed, without holding the page up if it is slow. */
  const checkScheduled = (pageId: string) => Promise.race([settleScheduled(pageId), new Promise<void>((r) => setTimeout(r, 6_000).unref())]);
  const Hashtags = z
    .array(
      z
        .string()
        .regex(/^#[\p{L}\p{N}_]+$/u, "Hashtags start with # and have no spaces")
        .max(80),
    )
    .max(12);

  app.get(
    "/api/pages/:id/photo-posts",
    route(async (req) => {
      const { pageId } = await ownerPage(req);
      await checkScheduled(pageId);
      return { posts: await listPhotoPosts(pageId) };
    }),
  );

  app.post(
    "/api/pages/:id/photo-posts",
    route(async (req) => {
      const { user, pageId } = await ownerPage(req);
      const { kind } = parse(z.object({ kind: z.enum(["photo", "text"]).optional() }).strict(), req.body ?? {});
      return { post: await createDraft(pageId, user.id, kind) };
    }),
  );

  app.get(
    "/api/photo-posts/:id",
    route(async (req) => {
      let { post } = await ownerPost(req);
      if (post.scheduledFor && Date.parse(post.scheduledFor) <= Date.now()) {
        await checkScheduled(post.pageId);
        post = (await getPhotoPost(post.id)) ?? post;
      }
      const posted = post.status === "draft" ? null : await postedMeta(post.id);
      return { post, images: await listImagesForPost(post.id), posted };
    }),
  );

  // Live likes, comments, shares and views from Facebook (one call each time a posted post is opened).
  app.get(
    "/api/photo-posts/:id/stats",
    route(async (req) => {
      const { post } = await ownerPost(req);
      return { stats: await photoPostStats(post.id) };
    }),
  );

  app.patch(
    "/api/photo-posts/:id",
    route(async (req) => {
      const { post } = await ownerPost(req);
      const patch = parse(DraftFields, req.body);
      if (patch.characterId) await characterOnPage(post.pageId, patch.characterId);
      return { post: await updateDraft(post, patch) };
    }),
  );

  app.delete(
    "/api/photo-posts/:id",
    route(async (req) => {
      const { post } = await ownerPost(req);
      await deleteDraft(post);
      return { ok: true };
    }),
  );

  app.post(
    "/api/photo-posts/:id/clear",
    route(async (req) => {
      const { post } = await ownerPost(req);
      return { post: await clearDraft(post) };
    }),
  );

  app.post(
    "/api/photo-posts/:id/images",
    route(async (req, reply) => {
      const { user, post } = await ownerPost(req);
      if (post.status !== "draft") throw new HttpError(409, "This post is already on Facebook.");
      const body = parse(
        z
          .object({
            characterId: z.uuid().nullable().optional(),
            prompt: z.string().trim().max(LIMITS.prompt),
            style: z.enum(STYLE_IDS),
            shot: presetId(PHOTO_SHOT_IDS).nullable().optional(),
            mood: presetId(MOOD_IDS).nullable().optional(),
            ...OutfitPickFields,
            ...HairPickFields,
            place: presetId(PLACE_IDS).nullable().optional(),
            environment: z.enum(ENVIRONMENT_IDS).nullable().optional(),
            model: ModelId,
            aspect: z.enum(ASPECTS),
          })
          .strict(),
        req.body,
      );
      needsPrompt(body);
      const character = await characterOnPage(post.pageId, body.characterId);
      const modelId = await pickModel(body.model);
      const stop = stopSignal(req, reply);
      // A photo for a week plan's idea counts towards what the plan cost.
      const image = await forPlan(post.planId, () =>
        generatePostImage(post.pageId, user.id, { ...body, character, modelId, postId: post.id, extra: post }, stop),
      );
      // The newest image becomes the chosen one, saved with the draft.
      return { image, post: await updateDraft(post, { imageId: image.id }) };
    }),
  );

  // Clothes and background photos: one of each per draft, sent after the character's images.
  const RefKind = z.object({ id: z.uuid(), kind: z.enum(["clothes", "background"]) });
  app.put(
    "/api/photo-posts/:id/references/:kind",
    UPLOAD,
    route(async (req) => {
      const { user, post } = await ownerPost(req);
      const { kind } = parse(RefKind, req.params);
      const body = parse(Jpeg.strict(), req.body);
      return { post: await setReference(post, kind, Buffer.from(body.jpeg, "base64"), user.id) };
    }),
  );
  app.delete(
    "/api/photo-posts/:id/references/:kind",
    route(async (req) => {
      const { post } = await ownerPost(req);
      const { kind } = parse(RefKind, req.params);
      return { post: await removeReference(post, kind) };
    }),
  );

  app.post(
    "/api/photo-posts/:id/uploads",
    UPLOAD,
    route(async (req) => {
      const { user, post } = await ownerPost(req);
      if (post.status !== "draft") throw new HttpError(409, "This post is already on Facebook.");
      const body = parse(Jpeg.strict(), req.body);
      const image = await uploadImage({ pageId: post.pageId, userId: user.id, purpose: "post", characterId: null, jpeg: Buffer.from(body.jpeg, "base64"), postId: post.id });
      return { image, post: await updateDraft(post, { imageId: image.id }) };
    }),
  );

  app.post(
    "/api/pages/:id/post-caption",
    route(async (req, reply) => {
      const { pageId } = await ownerPage(req);
      const body = parse(
        z
          .object({
            characterId: z.uuid().nullable().optional(),
            scene: z.string().trim().max(LIMITS.prompt),
            notes: z.string().trim().max(LIMITS.notes).optional(),
            refinement: z.enum(["shorter", "stronger_hook", "warmer", "in_voice", "fix_spelling", "custom"]).optional(),
            current: z.string().max(LIMITS.caption).optional(),
            textOnly: z.boolean().optional(),
            /** "Show prompt": return the instructions instead of writing. No AI call. */
            preview: z.boolean().optional(),
          })
          .strict(),
        req.body,
      );
      if (body.refinement && !body.current?.trim()) throw new HttpError(400, "Write a caption first.");
      const character = await characterOnPage(pageId, body.characterId);
      const input = { character, scene: body.scene, notes: body.notes, refinement: body.refinement, current: body.current, textOnly: body.textOnly };
      if (body.preview) {
        const { system, prompt } = await captionPrompt(pageId, input);
        return { system, prompt };
      }
      return writePhotoCaption(pageId, input, stopSignal(req, reply));
    }),
  );

  // Library images added to a draft's photos (copies), after the ones there.
  app.post(
    "/api/photo-posts/:id/assets",
    route(async (req) => {
      const { user, post } = await ownerPost(req);
      const { assetIds } = parse(z.object({ assetIds: z.array(z.uuid()).min(1).max(MAX_PHOTOS) }).strict(), req.body);
      const r = await addAssetsToDraft(post, [...new Set(assetIds)], user.id);
      return { post: r.post, images: await listImagesForPost(post.id) };
    }),
  );

  app.post(
    "/api/photo-posts/:id/publish",
    route(async (req) => {
      const { post } = await ownerPost(req);
      const body = parse(z.object({ hashtags: Hashtags }).strict(), req.body);
      return { post: await publishDraft(post, body.hashtags) };
    }),
  );

  // Best times for this post's Page, the same suggestions movies get.
  app.get(
    "/api/photo-posts/:id/slots",
    route(async (req) => {
      const { post } = await ownerPost(req);
      return suggestSlots(post.pageId, await timezoneFor(post.pageId));
    }),
  );

  app.post(
    "/api/photo-posts/:id/schedule",
    route(async (req) => {
      const { post } = await ownerPost(req);
      const body = parse(z.object({ hashtags: Hashtags, scheduledFor: z.iso.datetime({ offset: true }) }).strict(), req.body);
      return { post: await scheduleDraft(post, body.hashtags, new Date(body.scheduledFor)) };
    }),
  );

  app.delete(
    "/api/photo-posts/:id/schedule",
    route(async (req) => {
      const { post } = await ownerPost(req);
      return { post: await cancelSchedule(post) };
    }),
  );
}
