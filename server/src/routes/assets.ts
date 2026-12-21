import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner } from "../auth.js";
import { ASSET_FILTERS, addToCharacterSet, deleteAsset, listAssets, useInNewPost } from "../assets/assets.js";
import { getPage } from "../facebook/pages.js";
import { uploadImage } from "../studio/studio.js";
import { errorReply, HttpError, parse } from "./api.js";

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
      return { post: await useInNewPost(parse(AssetParams, req.params).assetId, pageId, user.id) };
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
