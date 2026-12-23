import { Readable } from "node:stream";
import { waitUntil } from "@vercel/functions";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner } from "../auth.js";
import { blobInfo, openBlob } from "../batches/media.js";
import { getPage } from "../facebook/pages.js";
import { getCharacter } from "../studio/studio.js";
import { inPageWorkspace } from "../workspace.js";
import { budget, createDraft, getMotion, jobForWebhook, MotionError, openMotion, pictures, pictureUpload, refresh, remove, resultPath, save, start, stop } from "../motion/motion.js";
import { CLIP_MAX_BYTES, PROMPT_MAX, verifyGatewaySignature } from "../motion/rules.js";
import { errorReply, HttpError, parse } from "./api.js";

/**
 * Upload → Motion: Kling motion control jobs. Super admin only (role table in DEPLOY.md); the webhook is public and
 * trusts only AI Gateway's signature (see PUBLIC_PREFIXES in app.ts).
 */
const Uuid = z.object({ id: z.uuid() });
const PageId = z.string().min(1).max(64);
const PIECE = 4 * 1024 ** 2;

export async function motionRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        if (error instanceof MotionError) return reply.code(error.status).send({ error: error.message });
        return errorReply(reply, error);
      }
    };

  const owned = async (req: FastifyRequest) => {
    requireOwner(req);
    const m = await getMotion(parse(Uuid, req.params).id);
    if (!m) throw new HttpError(404, "Motion video not found.");
    return m;
  };

  /** What the Motion tab needs to open: the month's budget, prices, and the newest attempt still waiting on the person. */
  app.get(
    "/api/motion",
    route(async (req) => {
      requireOwner(req);
      // Not strict: Vercel's /api rewrite adds ?path= to every request.
      const { pageId } = parse(z.object({ pageId: PageId }), req.query);
      if (!(await getPage(pageId))) throw new HttpError(404, "Page not found.");
      const open = await openMotion(pageId);
      return { budget: await budget(), open: open?.status === "running" ? await refresh(open.id) : open };
    }),
  );

  app.get(
    "/api/characters/:id/motion-pictures",
    route(async (req) => {
      requireOwner(req);
      const c = await getCharacter(parse(Uuid, req.params).id);
      if (!c) throw new HttpError(404, "Character not found.");
      return { pictures: await pictures(c.id) };
    }),
  );

  app.post(
    "/api/motion",
    route(async (req) => {
      const user = requireOwner(req);
      const body = parse(
        z
          .object({
            pageId: PageId,
            name: z.string().trim().min(1).max(200),
            size: z.number().int().min(1).max(CLIP_MAX_BYTES),
            contentType: z.enum(["video/mp4", "video/quicktime"]),
          })
          .strict(),
        req.body,
      );
      if (!(await getPage(body.pageId))) throw new HttpError(404, "Page not found.");
      return await createDraft(body.pageId, user.id, body);
    }),
  );

  app.post(
    "/api/motion/:id/start",
    route(async (req) => {
      const m = await owned(req);
      const body = parse(
        z
          .object({
            source: z.enum(["character", "upload"]).default("character"),
            characterId: z.uuid().nullable(),
            imageId: z.uuid().nullable(),
            title: z.string().trim().max(200),
            format: z.enum(["reel", "video"]),
            prompt: z.string().trim().max(PROMPT_MAX),
            orientation: z.enum(["video", "image"]),
            keepSound: z.boolean(),
            mode: z.enum(["std", "pro"]),
            clipSec: z.number().positive().max(600),
            clipWidth: z.number().int().positive().max(20_000).nullable(),
            clipHeight: z.number().int().positive().max(20_000).nullable(),
          })
          .strict(),
        req.body,
      );
      return { motion: await start(m.id, body) };
    }),
  );

  app.post(
    "/api/motion/:id/picture",
    route(async (req) => {
      const m = await owned(req);
      const body = parse(z.object({ size: z.number().int().min(1), contentType: z.enum(["image/jpeg", "image/png"]) }).strict(), req.body);
      return await pictureUpload(m.id, body);
    }),
  );

  app.get(
    "/api/motion/:id",
    route(async (req) => {
      const m = await owned(req);
      return { motion: m.status === "running" ? await refresh(m.id) : m };
    }),
  );

  app.post(
    "/api/motion/:id/stop",
    route(async (req) => ({ motion: await stop((await owned(req)).id) })),
  );

  app.post(
    "/api/motion/:id/save",
    route(async (req) => {
      const user = requireOwner(req);
      const m = await owned(req);
      return await save(m.id, user.id);
    }),
  );

  app.delete(
    "/api/motion/:id",
    route(async (req) => {
      await remove((await owned(req)).id);
      return { ok: true };
    }),
  );

  /** The finished video before it is saved, streamed in pieces like other movies. */
  app.get(
    "/api/motion/:id/video",
    route(async (req, reply) => {
      const m = await owned(req);
      const path = await resultPath(m.id);
      if (!path) throw new HttpError(404, "File not found.");
      const header = req.headers.range;
      const asked = typeof header === "string" ? /^bytes=(\d+)-(\d*)$/.exec(header) : null;
      let range: string | undefined;
      if (asked) range = `bytes=${asked[1]}-${Math.min(asked[2] ? Number(asked[2]) : Infinity, Number(asked[1]) + PIECE - 1)}`;
      else if (((await blobInfo(path))?.size ?? 0) > PIECE) range = `bytes=0-${PIECE - 1}`;
      const r = await openBlob(path, range);
      if (!r) throw new HttpError(404, "File not found.");
      reply.header("content-type", "video/mp4");
      for (const name of ["content-length", "content-range"]) {
        const v = r.headers.get(name);
        if (v) reply.header(name, v);
      }
      reply.header("content-security-policy", "default-src 'none'; sandbox");
      reply.header("accept-ranges", "bytes");
      reply.header("cache-control", "private, max-age=300");
      reply.code(r.status);
      return reply.send(Readable.fromWeb(r.stream as import("node:stream/web").ReadableStream));
    }),
  );

  // ---- AI Gateway webhook (public) ----------------------------------------------------------
  // Its own plugin so the raw-body parser applies here only: the signature covers the exact bytes.
  await app.register(async (hook) => {
    hook.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 64 * 1024 }, (_req, body, done) => done(null, body));
    hook.post("/api/webhooks/motion/:id", async (req, reply) => {
      const p = Uuid.safeParse(req.params);
      const job = p.success ? await jobForWebhook(p.data.id) : null;
      const raw = Buffer.isBuffer(req.body) ? req.body : null;
      const sig = req.headers["x-ai-gateway-signature"];
      if (!p.success || !job || !raw || !verifyGatewaySignature(typeof sig === "string" ? sig : undefined, raw, job.webhook_secret)) {
        return reply.code(403).send({ error: "Forbidden." });
      }
      let event: { type?: string; data?: { jobId?: string } };
      try {
        event = JSON.parse(raw.toString("utf8"));
      } catch {
        return reply.code(400).send({ error: "Invalid JSON." });
      }
      if (!job.job_id || event.data?.jobId !== job.job_id) return reply.code(403).send({ error: "Forbidden." });
      // Answer within AI Gateway's 10 seconds; fetching and storing the video carries on after the reply.
      if (job.status === "running") {
        const work = inPageWorkspace(job.page_id, () => refresh(p.data.id, 0)).catch((e) => console.warn("Motion webhook refresh failed:", e instanceof Error ? e.message : e));
        try {
          waitUntil(work);
        } catch {
          // Not on Vercel: the promise simply keeps running in this process.
        }
      }
      return reply.code(200).send({ ok: true });
    });
  });
}
