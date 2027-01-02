import { Readable } from "node:stream";
import { waitUntil } from "@vercel/functions";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { announceRequest, declineRequest, listAccessRequests, requestAccess } from "../accessRequests.js";
import { generateCaption } from "../ai/captions.js";
import { heldWritten, holdWritten, keepWritten, Stopped, writeMovieWords, writtenPrompt, type WrittenWords } from "../batches/words.js";
import { followsMovie } from "../youtube/words.js";
import { modelSpeeds } from "../ai/modelSpeeds.js";
import { textModels } from "../ai/textModels.js";
import { hasPageGatewayKey, setPageGatewayKey } from "../ai/gatewayKey.js";
import { withAi } from "../ai/ready.js";
import { AI_PROVIDERS, aiKeys, checkKey, setWorkspaceKey, type AiProviderId } from "../ai/workspaceKeys.js";
import { draftInstruction } from "../ai/instructionDraft.js";
import { MAX_INSTRUCTION_CHARS, MAX_RULE_CHARS, MAX_RULES, polishText } from "../ai/polish.js";
import { AiError, ollamaInfo } from "../ai/providers.js";
import { BudgetError, rateCaption, textModelRatings, textModelTimes, timeUntimed } from "../spend/spend.js";
import { contributorStats } from "../analytics/contributors.js";
import { earnings, earningsFigure, pagesWithEarnings, PERIODS } from "../facebook/earnings.js";
import { dashboard, MIN_POSTS_FOR_STRATEGY, suggestSlots } from "../analytics/stats.js";
import { generateStrategy, getStrategy, NotEnoughHistory } from "../analytics/strategy.js";
import {
  AuthError,
  canUsePage,
  clearSessionCookie,
  consume,
  createSession,
  getUser,
  inviteUser,
  linkInfo,
  listUsers,
  login,
  logout,
  requestReset,
  requireOwner,
  requirePage,
  requirePlatformAdmin,
  requireUser,
  resendInvite,
  setPassword,
  setSessionCookie,
  throttle,
  updateUser,
  usageToday,
  type User,
} from "../auth.js";
import {
  abortMultipart,
  blobInfo,
  completeMultipart,
  deleteBlobs,
  IMAGE_TYPES,
  MAX_THUMB_BYTES,
  MAX_VIDEO_BYTES,
  newKey,
  openBlob,
  ownsKey,
  putObject,
  servableType,
  signedPut,
  SINGLE_PUT_MAX,
  startMultipart,
  storageReady,
  StorageError,
  VIDEO_TYPES,
} from "../batches/media.js";
import { createBatch, deleteBatchRow, getBatch, listBatches, updateBatch, type Batch } from "../batches/repository.js";
import { config } from "../config.js";
import { syncPage } from "../facebook/insights.js";
import { ConnectError, connectToken, disconnectPage, getPage, listPages, setCaptionRules } from "../facebook/pages.js";
import { continueUpload, facebookStatus, preflight, publish, PublishError } from "../facebook/publish.js";
import { pinnedVideos, pinVideo, unpinVideo } from "../facebook/pinnedVideos.js";
import { searchVideos } from "../facebook/videoSearch.js";
import { listScheduledVideos, postScheduledNow } from "../facebook/scheduledVideos.js";
import { ASPECTS, imageMime } from "../facebook/imageModels.js";
import {
  ImageModelListSchema,
  imageModelCatalog,
  imageModelsForPicker,
  imageModelsForSettings,
  ModelListError,
  saveImageModelList,
  setDefaultImageModel,
} from "../facebook/imageModelList.js";
import {
  applyArtwork,
  applyFrame,
  applyUploaded,
  artworkImage,
  deleteArtwork,
  generateArtwork,
  generateMovieArtwork,
  getArtwork,
  isJpeg,
  listArtwork,
  listFrames,
  listMovieArtwork,
  listPageVideos,
  videoPlayLink,
  videoStats,
  markMovieArtworkUsed,
  modelRatings,
  rateArtwork,
  ThumbError,
  TITLED_MAX_BYTES,
  MAX_ART_INSTRUCTIONS,
  MAX_ART_TITLE,
} from "../facebook/thumbnails.js";
import { openPageVideo } from "../facebook/videoFile.js";
import { prepareRepost, repostRemoved } from "../facebook/repost.js";
import { ArtworkReference, artworkReferences } from "../studio/artworkReference.js";
import { mailConfigured, MailNotConfigured } from "../mail.js";
import { passwordProblem, sha256 } from "../security.js";
import { getPageSettings, PageSettingsFormSchema, PageSettingsSchema, savePageSettings, timezoneFor } from "../pageSettings.js";
import { defaultSystemInstruction, getSettings, saveSettings, SettingsSchema } from "../settings.js";
import { StudioError } from "../studio/studio.js";
import { WardrobeError } from "../studio/wardrobe.js";
import { InstagramError, instagramOpen } from "../instagram/access.js";
import { accountsByPage } from "../instagram/account.js";
import { stopForNewVideo } from "../instagram/alone.js";
import { youtubeOpen } from "../youtube/access.js";
import { channelsByPage } from "../youtube/channels.js";
import { YouTubeError } from "../youtube/google.js";
import { channelArtwork, channelVideoForPost, generateForChannelVideo, useChannelArtwork } from "../youtube/library.js";
import { YouTubeAskSchema } from "./youtubeAsk.js";
import { InstagramAskSchema } from "./instagramAsk.js";
import { saveThumbnailDefault, ThumbnailDesignSchema, thumbnailDefaults } from "../thumbnailDefaults.js";

const IdParam = z.object({ id: z.string().min(1).max(120) });
const UserIdParam = z.object({ id: z.uuid() });

/** An AI provider's key to save, or null to remove the saved one. */
const KeyBody = z.object({ key: z.string().trim().regex(/^[A-Za-z0-9_\-.]{20,300}$/, "That doesn't look like an API key.").nullable() }).strict();
const KEY_FROM: Record<AiProviderId, string> = { gateway: "Vercel AI Gateway", anthropic: "Anthropic", ollama: "Ollama Cloud" };
/** Refuses a key its provider doesn't accept, or that couldn't be checked. */
async function mustWork(provider: AiProviderId, key: string, stop?: AbortSignal) {
  const check = await checkKey(provider, key, stop);
  if (check === "rejected") throw new HttpError(400, `${KEY_FROM[provider]} refused this key. Nothing was saved.`);
  if (check === "unreachable") throw new HttpError(502, `Couldn't reach ${KEY_FROM[provider]} to check the key. Nothing was saved; try again.`);
}
const LOCKED = ["uploading", "scheduled", "published", "removed"];
const UPLOAD_LINKS_PER_HOUR = 60;

const ImageModelParam = z.string().trim().min(1).max(100).optional();
/** The person's own words for the art generator: the title to letter and extra direction. Both optional. */
const ArtDirectionFields = {
  title: z.string().trim().max(MAX_ART_TITLE).optional(),
  instructions: z.string().trim().max(MAX_ART_INSTRUCTIONS).optional(),
};
/** The model a request named, or the picker's default when it named none. */
const pickModel = async (m: string | undefined) => m ?? (await imageModelsForPicker()).defaultId;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return r.data;
}

export function errorReply(reply: FastifyReply, error: unknown) {
  if (
    error instanceof HttpError ||
    error instanceof AuthError ||
    error instanceof AiError ||
    error instanceof BudgetError ||
    error instanceof PublishError ||
    error instanceof ThumbError ||
    error instanceof ModelListError ||
    error instanceof StudioError ||
    error instanceof WardrobeError ||
    error instanceof YouTubeError ||
    error instanceof InstagramError
  ) {
    return reply.code(error.status).send({ error: error.message });
  }
  if (error instanceof ConnectError) return reply.code(400).send({ error: error.message });
  if (error instanceof StorageError) return reply.code(502).send({ error: error.message });
  if (error instanceof NotEnoughHistory) return reply.code(409).send({ error: error.message });
  if (error instanceof MailNotConfigured) return reply.code(503).send({ error: error.message });
  // Postgres can't store a null character in text; that is the sender's mistake, not a server fault.
  if ((error as { code?: unknown } | null)?.code === "22021") return reply.code(400).send({ error: "The text contains a character that can't be saved." });
  reply.log.error(error);
  return reply.code(500).send({ error: "Something went wrong on the server. Try again." });
}

// req.ip reads X-Forwarded-For only when the proxy is trusted (see TRUST_PROXY). Reading the header directly
// would let anyone pick their own address and slip past the sign-in and reset limits.
const ip = (req: FastifyRequest) => (req.ip || "unknown").slice(0, 64);

/** Contributors see movies they uploaded and movies for Pages assigned to them. */
const canSeeBatch = (user: User, b: Batch) => user.role === "owner" || b.uploadedBy === user.id || canUsePage(user, b.pageId);
// Only ever asked about movies of the open workspace: getBatch and listBatches return no others.

async function batchFor(user: User, id: string, opts: { edit?: boolean } = {}): Promise<Batch> {
  const b = await getBatch(id);
  if (!b || !canSeeBatch(user, b)) throw new HttpError(404, "Batch not found.");
  if (opts.edit) {
    if (user.role !== "owner" && b.uploadedBy !== user.id) throw new HttpError(403, "You can only edit movies you uploaded.");
    if (LOCKED.includes(b.status)) throw new HttpError(409, `This movie is ${b.status} and can no longer be edited.`);
  }
  return b;
}

/**
 * A movie as the browser gets it. Storage keys stay on the server: the browser only needs to know whether a
 * file exists and when it changes, so each key is replaced by a short fingerprint of it.
 */
const fileRef = (key: string | null) => (key ? sha256(key).slice(0, 12) : null);
export const outward = (b: Batch): Batch => ({ ...b, videoPath: fileRef(b.videoPath), thumbPath: fileRef(b.thumbPath) });

const withPreflight = async (b: Batch) => ({ batch: outward(b), preflight: await preflight(b, b.scheduledFor) });

const BatchPatch = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(5000),
    format: z.enum(["reel", "video"]),
    pageId: z.string().max(64).nullable(),
    caption: z.string().max(10_000),
    hashtags: z
      .array(
        z
          .string()
          .regex(/^#[\p{L}\p{N}_]+$/u, "Hashtags start with # and have no spaces")
          .max(80),
      )
      .max(12),
    scheduledFor: z.iso.datetime({ offset: true }).nullable(),
  })
  .partial()
  .strict();

const Dimensions = {
  durationSec: z
    .number()
    .min(0)
    .max(4 * 3600)
    .nullable(),
  width: z.number().int().min(1).max(10_000).nullable(),
  height: z.number().int().min(1).max(10_000).nullable(),
};

/**
 * Aborts when the browser cancels the request (the Stop button), so long AI calls end early.
 * Node reports a cancelled request as an "aborted" error on the request, and the response closes unfinished.
 * On Vercel this needs `supportsCancellation` in vercel.json.
 */
export const stopSignal = (req: FastifyRequest, reply: FastifyReply) => {
  const ac = new AbortController();
  const stop = () => ac.abort();
  req.raw.once("aborted", stop);
  req.raw.once("error", stop);
  reply.raw.once("close", () => {
    if (!reply.raw.writableFinished) stop();
  });
  return ac.signal;
};

export async function apiRoutes(app: FastifyInstance) {
  // Every route runs inside this wrapper so errors map to clear JSON responses.
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        return errorReply(reply, error);
      }
    };

  // ---- Auth (public) -------------------------------------------------------
  app.post(
    "/api/auth/login",
    route(async (req, reply) => {
      const body = parse(z.object({ email: z.email().max(254), password: z.string().min(1).max(200) }).strict(), req.body);
      const session = await login(body.email, body.password, ip(req));
      setSessionCookie(reply, session);
      return { ok: true };
    }),
  );

  app.post(
    "/api/auth/logout",
    route(async (req, reply) => {
      await logout(req);
      clearSessionCookie(reply);
      return { ok: true };
    }),
  );

  app.post(
    "/api/auth/forgot",
    route(async (req) => {
      const body = parse(z.object({ email: z.email().max(254) }).strict(), req.body);
      await requestReset(body.email, ip(req)).catch((e) => {
        if (e instanceof AuthError) throw e; // throttled
        req.log.error(e); // mail problems are not revealed to the requester
      });
      return { ok: true };
    }),
  );

  app.post(
    "/api/auth/request-access",
    route(async (req) => {
      const body = parse(
        z.object({ email: z.email().max(254), name: z.string().trim().min(1).max(80), pages: z.string().trim().max(300).default("") }).strict(),
        req.body,
      );
      if (await requestAccess(body, ip(req))) {
        // Sent after the reply, so a new address doesn't answer slower than a known one.
        const work = announceRequest(body).catch((e) => req.log.error(e));
        if (config.isVercel) waitUntil(work);
      }
      return { ok: true };
    }),
  );

  const Token = z.string().min(20).max(100);

  app.post(
    "/api/auth/link",
    route(async (req) => {
      const body = parse(z.object({ token: Token }).strict(), req.body);
      return linkInfo(body.token);
    }),
  );

  app.post(
    "/api/auth/set-password",
    route(async (req, reply) => {
      const body = parse(z.object({ token: Token, password: z.string().max(200), name: z.string().trim().max(80).optional() }).strict(), req.body);
      const problem = passwordProblem(body.password);
      if (problem) throw new HttpError(400, problem);
      const { userId, workspaceId } = await setPassword(body.token, body.password, body.name);
      setSessionCookie(reply, await createSession(userId, workspaceId));
      return { ok: true };
    }),
  );

  // ---- Me ------------------------------------------------------------------
  app.get(
    "/api/me",
    route(async (req) => {
      const user = requireUser(req);
      const [settings, keys, usage, defaults] = await Promise.all([getSettings(), aiKeys(), usageToday(user.id), thumbnailDefaults(user)]);
      return {
        user,
        usage,
        /** Their own starting text setup for thumbnails, per Page, the latest saved first. */
        thumbnailDefaults: defaults,
        app: {
          graphVersion: config.facebook.graphVersion,
          aiProvider: settings.aiProvider,
          /** The AI providers this workspace can use now. None means AI is off here, except on Pages with their own key. */
          aiReady: keys.filter((k) => k.source).map((k) => k.provider),
          aiModel:
            settings.aiProvider === "anthropic" ? settings.anthropicModel : settings.aiProvider === "gateway" ? settings.gatewayModel : settings.ollamaModel,
          timezone: settings.timezone,
          minPostsForStrategy: MIN_POSTS_FOR_STRATEGY,
          mailConfigured: mailConfigured(),
          storageConfigured: storageReady(),
          /** This workspace may connect channels and send videos. */
          youtube: youtubeOpen(),
          /** This workspace may link Instagram accounts. */
          instagram: instagramOpen(),
        },
      };
    }),
  );

  // Their own only: another person's default for the same Page is never read or changed.
  app.put(
    "/api/pages/:id/thumbnail-default",
    route(async (req) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      requirePage(user, p.id);
      await saveThumbnailDefault(user.id, p.id, parse(ThumbnailDesignSchema, req.body));
      return { ok: true };
    }),
  );

  // ---- Pages ---------------------------------------------------------------
  app.get(
    "/api/pages",
    route(async (req) => {
      const user = requireUser(req);
      const pages = await withAi((await listPages()).filter((p) => canUsePage(user, p.id)));
      // The channel is the super admin's, like everything else about YouTube.
      const [channels, accounts] = user.role === "owner" ? await Promise.all([channelsByPage(), accountsByPage()]) : [new Map(), new Map()];
      // Whether a Page earns is the super admin's too. It only sizes Home's placeholder; the amount comes with the dashboard.
      const earning = user.role === "owner" ? await pagesWithEarnings(pages.map((p) => p.id)) : new Set<string>();
      return pages.map((p) => ({ ...p, youtube: channels.get(p.id) ?? null, instagram: accounts.get(p.id) ?? null, earns: earning.has(p.id) }));
    }),
  );

  app.post(
    "/api/pages/connect",
    route(async (req) => {
      requireOwner(req);
      const body = parse(z.object({ token: z.string().min(20).max(1000) }).strict(), req.body);
      const pages = await connectToken(body.token);
      return { pages };
    }),
  );

  app.delete(
    "/api/pages/:id",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      if (!(await getPage(p.id))) throw new HttpError(404, "Page not found.");
      await disconnectPage(p.id);
      return { ok: true };
    }),
  );

  app.post(
    "/api/pages/:id/sync",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      // No body syncs everything, as the app always did. Home asks part by part, so its line can say which one is running.
      const body = parse(z.object({ part: z.enum(["page", "earnings"]).optional() }).strict(), req.body ?? {});
      if (!(await getPage(p.id))) throw new HttpError(404, "Page not found.");
      try {
        return await syncPage(p.id, body.part);
      } catch (e) {
        throw new HttpError(502, e instanceof Error ? e.message : String(e));
      }
    }),
  );

  app.put(
    "/api/pages/:id/rules",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      const body = parse(z.object({ rules: z.array(z.string().trim().min(1).max(MAX_RULE_CHARS)).max(MAX_RULES) }).strict(), req.body);
      if (!(await getPage(p.id))) throw new HttpError(404, "Page not found.");
      await setCaptionRules(p.id, body.rules);
      return getPage(p.id);
    }),
  );

  // Per-Page settings are owner-only and deliberately not part of /api/pages, which contributors can read.
  const PageRules = z.array(z.string().trim().min(1).max(MAX_RULE_CHARS)).max(MAX_RULES);

  app.get(
    "/api/pages/:id/settings",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      const settings = await getPageSettings(p.id);
      if (!settings) throw new HttpError(404, "Page not found.");
      return { settings };
    }),
  );

  app.put(
    "/api/pages/:id/settings",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      const body = parse(z.object({ settings: PageSettingsSchema, rules: PageRules }).strict(), req.body);
      if (!(await getPage(p.id))) throw new HttpError(404, "Page not found.");
      await savePageSettings(p.id, body.settings, body.rules);
      return { settings: await getPageSettings(p.id), page: await getPage(p.id) };
    }),
  );

  // A Page's own AI Gateway key. Owner only; the key is never sent back, only whether one is saved.
  app.get(
    "/api/pages/:id/ai-gateway-key",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      if (!(await getPage(p.id))) throw new HttpError(404, "Page not found.");
      return { hasKey: await hasPageGatewayKey(p.id) };
    }),
  );

  app.put(
    "/api/pages/:id/ai-gateway-key",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      const { key } = parse(
        KeyBody,
        req.body,
      );
      if (!(await getPage(p.id))) throw new HttpError(404, "Page not found.");
      if (key) await mustWork("gateway", key);
      await setPageGatewayKey(p.id, key);
      return { hasKey: !!key };
    }),
  );

  // Drafts a caption instruction from the form as it is now (saved or not). Saves nothing.
  app.post(
    "/api/pages/:id/instruction-draft",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      const body = parse(
        z
          .object({
            settings: PageSettingsFormSchema,
            rules: PageRules,
            withoutInsights: z.boolean().optional(),
            feedback: z.string().trim().min(1).max(500).optional(),
            previous: z.string().trim().max(12_000).optional(),
          })
          .strict(),
        req.body,
      );
      const page = await getPage(p.id);
      if (!page) throw new HttpError(404, "Page not found.");
      // The draft is what is being written, so an empty custom instruction must not block asking for one.
      return draftInstruction({ pageId: page.id, pageName: page.name, ...body });
    }),
  );

  // Rewrites a caption instruction or a Page's rules for clarity; nothing is saved here.
  app.post(
    "/api/ai/polish",
    route(async (req, reply) => {
      requireOwner(req);
      const body = parse(
        z
          .object({
            kind: z.enum(["instruction", "rules"]),
            text: z.string().trim().min(1).max(MAX_INSTRUCTION_CHARS),
            /** The Page whose AI choice to use; the workspace default when left out. */
            pageId: z.string().min(1).max(120).optional(),
            ai: z
              .object({ aiProvider: z.enum(["anthropic", "ollama", "gateway"]).nullable(), aiModel: z.string().trim().max(100) })
              .strict()
              .optional(),
          })
          .strict(),
        req.body,
      );
      if (body.pageId && !(await getPage(body.pageId))) throw new HttpError(404, "Page not found.");
      return polishText(body.kind, body.text, body.pageId ? body.ai : null, stopSignal(req, reply), body.pageId ?? null);
    }),
  );

  app.get(
    "/api/pages/:id/dashboard",
    route(async (req) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      requirePage(user, p.id);
      const page = await getPage(p.id);
      if (!page) throw new HttpError(404, "Page not found.");
      // Per-person figures compare people by name, so only the super admin gets them. They cover every Page of the workspace.
      const contributors = user.role === "owner" ? await contributorStats() : undefined;
      // Money is the super admin's alone (DEPLOY.md): a contributor's Home is sent no earnings at all.
      const earned = user.role === "owner" ? await earningsFigure(p.id) : undefined;
      return { page, ...(await dashboard(p.id, await timezoneFor(p.id))), strategy: await getStrategy(p.id), contributors, earnings: earned };
    }),
  );

  // Home's Earnings tab (Figma 94): the amount, its days, and what Facebook says it came from. Super admin only.
  app.get(
    "/api/pages/:id/earnings",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      // Not a strict schema: Vercel adds its own keys to the query in production.
      const days = PERIODS.find((d) => String(d) === String((req.query as { days?: unknown } | undefined)?.days)) ?? 28;
      if (!(await getPage(p.id))) throw new HttpError(404, "Page not found.");
      return earnings(p.id, days);
    }),
  );

  app.post(
    "/api/pages/:id/strategy",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      const page = await getPage(p.id);
      if (!page) throw new HttpError(404, "Page not found.");
      return generateStrategy(page.id, page.name, await timezoneFor(page.id));
    }),
  );

  // ---- Batches -------------------------------------------------------------
  app.get(
    "/api/batches",
    route(async (req) => {
      const user = requireUser(req);
      return (await listBatches()).filter((b) => canSeeBatch(user, b)).map(outward);
    }),
  );

  app.post(
    "/api/batches",
    route(async (req) => {
      const user = requireUser(req);
      const body = parse(
        z
          .object({
            title: z.string().trim().min(1).max(200),
            format: z.enum(["reel", "video"]),
            pageId: z.string().max(64).nullable().optional(),
            // A video on the Page's YouTube channel that this post is the Facebook copy of. Super admin only.
            youtubeId: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/, "Invalid video id").optional(),
            ...Dimensions,
          })
          .strict(),
        req.body,
      );
      if (user.role !== "owner" && !user.pageIds.length) throw new HttpError(403, "You haven't been assigned to a Page yet. Ask the super admin.");
      if (body.pageId) requirePage(user, body.pageId);
      if (body.pageId && !(await getPage(body.pageId))) throw new HttpError(400, "Unknown Page.");
      const { youtubeId, ...movie } = body;
      if (youtubeId && user.role !== "owner") throw new HttpError(403, "Only the super admin can post a YouTube video to the Page.");
      if (youtubeId && !body.pageId) throw new HttpError(400, "Choose the Page this YouTube video belongs to.");
      // Asked before anything is made, so a video from another channel leaves no movie behind.
      const from = youtubeId ? await channelVideoForPost(body.pageId!, youtubeId, user.id) : null;
      await consume(user, "upload");
      const b = await createBatch({ ...movie, uploadedBy: user.id });
      const pageId = body.pageId ?? (user.role !== "owner" && user.pageIds.length === 1 ? user.pageIds[0]! : null);
      if (from) {
        try {
          await from.tie(b.id);
        } catch (e) {
          await deleteBatchRow(b.id);
          throw e;
        }
      }
      // YouTube's description starts the caption; the person edits it before posting.
      return outward(pageId || from ? await updateBatch(b.id, { ...(pageId ? { pageId } : {}), ...(from?.description.trim() ? { caption: from.description.slice(0, 10_000) } : {}) }) : b);
    }),
  );

  app.get(
    "/api/batches/:id",
    route(async (req) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      return withPreflight(await batchFor(user, p.id));
    }),
  );

  app.patch(
    "/api/batches/:id",
    route(async (req) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      const body = parse(BatchPatch, req.body);
      const b = await batchFor(user, p.id, { edit: true });
      if (user.role !== "owner" && body.scheduledFor !== undefined) throw new HttpError(403, "Only the super admin can schedule posts.");
      if (body.pageId && !(await getPage(body.pageId))) throw new HttpError(400, "Unknown Page.");
      if (body.pageId) requirePage(user, body.pageId);
      const status = b.status === "new" || b.status === "failed" ? "in_progress" : b.status;
      return withPreflight(await updateBatch(p.id, { ...body, status: user.role === "owner" ? status : b.status }));
    }),
  );

  app.delete(
    "/api/batches/:id",
    route(async (req) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      const b = await batchFor(user, p.id, { edit: true });
      await deleteBlobs([b.videoPath, b.thumbPath]);
      await deleteBatchRow(b.id);
      return { ok: true };
    }),
  );

  // Browser uploads go straight to private R2 storage with short-lived signed URLs, one file at a time.
  const UploadTarget = z.object({ batchId: z.string().min(1).max(120), kind: z.enum(["video", "thumbnail"]) });
  const ownUpload = async (req: FastifyRequest, batchId: string, key?: string) => {
    const user = requireUser(req);
    if (!storageReady()) throw new HttpError(503, "File storage is not set up yet. Ask the super admin to add the R2 settings.");
    const b = await batchFor(user, batchId, { edit: true });
    if (key !== undefined && !ownsKey(b.id, key)) throw new HttpError(400, "That file does not belong to this movie.");
    return b;
  };

  app.post(
    "/api/uploads/start",
    route(async (req) => {
      const body = parse(
        UploadTarget.extend({ name: z.string().trim().min(1).max(200), size: z.number().int().positive(), contentType: z.string().max(100) }).strict(),
        req.body,
      );
      const b = await ownUpload(req, body.batchId);
      // Each link is a 6-hour pass to write one file, so contributors get a generous but finite number of them.
      const user = requireUser(req);
      if (user.role !== "owner") await throttle(`upload-link:${user.id}`, UPLOAD_LINKS_PER_HOUR, 60, "Too many uploads started. Wait a while and try again.");
      const video = body.kind === "video";
      if (!(video ? VIDEO_TYPES : IMAGE_TYPES).includes(body.contentType))
        throw new HttpError(400, video ? "Upload an MP4 video." : "Upload a JPG, PNG or WebP image.");
      const max = video ? MAX_VIDEO_BYTES : MAX_THUMB_BYTES;
      if (body.size > max) throw new HttpError(413, `That file is too large (limit ${video ? "10 GB" : "10 MB"}).`);
      const key = newKey(b.id, body.name);
      if (body.size <= SINGLE_PUT_MAX) return { mode: "single" as const, key, url: await signedPut(key) };
      return { mode: "multipart" as const, key, ...(await startMultipart(key, body.contentType, body.size)) };
    }),
  );

  const MultipartRef = z.object({ batchId: z.string().min(1).max(120), key: z.string().min(1).max(400), uploadId: z.string().min(1).max(1024) });
  app.post(
    "/api/uploads/complete",
    route(async (req) => {
      const body = parse(
        MultipartRef.extend({
          parts: z
            .array(z.object({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().min(1).max(200) }).strict())
            .min(1)
            .max(10_000),
        }).strict(),
        req.body,
      );
      await ownUpload(req, body.batchId, body.key);
      await completeMultipart(body.key, body.uploadId, body.parts);
      return { ok: true };
    }),
  );

  app.post(
    "/api/uploads/abort",
    route(async (req) => {
      const body = parse(MultipartRef.strict(), req.body);
      await ownUpload(req, body.batchId, body.key);
      await abortMultipart(body.key, body.uploadId);
      return { ok: true };
    }),
  );

  // After the browser finishes an upload it tells us the pathname; we verify it in storage before saving.
  app.post(
    "/api/batches/:id/files",
    route(async (req) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      const body = parse(
        z
          .object({ kind: z.enum(["video", "thumbnail"]), pathname: z.string().min(1).max(400), name: z.string().trim().max(200), ...Dimensions })
          .partial({ durationSec: true, width: true, height: true })
          .strict(),
        req.body,
      );
      const b = await batchFor(user, p.id, { edit: true });
      if (!ownsKey(b.id, body.pathname)) throw new HttpError(400, "That file does not belong to this movie.");
      const info = await blobInfo(body.pathname);
      if (!info) throw new HttpError(400, "Upload not found in storage. Try again.");
      // Signed URLs can't cap size or type, so check the stored file and drop anything out of bounds.
      const okType = (body.kind === "video" ? VIDEO_TYPES : IMAGE_TYPES).includes(info.contentType);
      const okSize = info.size > 0 && info.size <= (body.kind === "video" ? MAX_VIDEO_BYTES : MAX_THUMB_BYTES);
      if (!okType || !okSize) {
        await deleteBlobs([body.pathname]);
        throw new HttpError(400, okType ? "That file is too large." : "Unsupported file type.");
      }
      if (body.kind === "video") {
        await deleteBlobs([b.videoPath !== body.pathname ? b.videoPath : null]);
        const updated = await updateBatch(b.id, {
          videoPath: body.pathname,
          videoName: body.name,
          videoBytes: info.size,
          durationSec: body.durationSec ?? null,
          width: body.width ?? null,
          height: body.height ?? null,
        });
        if (b.videoPath !== body.pathname) await stopForNewVideo(b.id);
        return withPreflight(updated);
      }
      await deleteBlobs([b.thumbPath !== body.pathname ? b.thumbPath : null]);
      return withPreflight(await updateBatch(b.id, { thumbPath: body.pathname, thumbName: body.name }));
    }),
  );

  app.post(
    "/api/batches/:id/caption",
    route(async (req) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      const body = parse(z.object({ refinement: z.enum(["shorter", "stronger_hook"]).optional() }).strict(), req.body ?? {});
      const b = await batchFor(user, p.id, { edit: true });
      if (body.refinement && !b.caption) throw new HttpError(400, "Generate a caption first.");
      if (!b.description.trim() && !body.refinement) throw new HttpError(400, "Write a short description of the movie first.");
      await consume(user, "ai");
      const page = b.pageId ? await getPage(b.pageId) : null;
      const result = await generateCaption(b, {
        refinement: body.refinement,
        pageName: page?.name,
        pageRules: page?.captionRules,
        pageSettings: page ? await getPageSettings(page.id) : null,
      });
      const saved = await withPreflight(
        await updateBatch(p.id, {
          caption: result.caption,
          hashtags: result.hashtags,
          checks: result.checks,
          captionProvider: result.provider,
          captionGeneratedAt: new Date().toISOString(),
          captionDraft: b.captionDraft + 1,
        }),
      );
      return { ...saved, request: result.request };
    }),
  );

  // ---- A movie's words in one go (Figma 107): caption, hashtags, checks, titles, and tags for YouTube ----
  /** A rewrite as the page shows it before it is kept. */
  const waiting = (w: WrittenWords) => ({ caption: w.caption, hashtags: w.hashtags, titles: w.titles, tags: w.tags, model: w.model, costUsd: w.costUsd });
  /** Tags are YouTube's, and YouTube is the super admin's (role table in DEPLOY.md). */
  const tagsFor = async (user: User, b: Batch) => (user.role === "owner" && b.pageId && (await followsMovie(b.pageId, b.id)) ? b.pageId : null);
  app.post(
    "/api/batches/:id/words",
    route(async (req, reply) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      const body = parse(
        z
          .object({
            change: z.string().trim().min(1).max(500).optional(),
            current: z.object({ caption: z.string().max(10_000), hashtags: z.array(z.string().max(200)).max(60) }).strict().optional(),
            tags: z.boolean().optional(),
          })
          .strict(),
        req.body ?? {},
      );
      const b = await batchFor(user, p.id, { edit: true });
      const now = body.current?.caption.trim() ?? b.caption.trim();
      if (!b.description.trim() && !(body.change && now)) throw new HttpError(400, "Write a short description of the movie first.");
      const stop = stopSignal(req, reply);
      await consume(user, "ai");
      const page = b.pageId ? await getPage(b.pageId) : null;
      const youtube = body.tags ? await tagsFor(user, b) : null;
      let written: WrittenWords;
      try {
        written = await writeMovieWords(
          b,
          { change: body.change, current: body.current ?? { caption: b.caption, hashtags: b.hashtags }, tags: !!youtube },
          { pageName: page?.name, pageRules: page?.captionRules, pageSettings: page ? await getPageSettings(page.id) : null },
          stop,
        );
      } catch (e) {
        if (e instanceof Stopped) throw new HttpError(499, "Stopped · nothing changed");
        throw e;
      }
      // A caption that is already there is only replaced once the person keeps the new one.
      if (now) {
        await holdWritten(b.id, written);
        return { ...(await withPreflight(b)), request: written.request, next: waiting(written), youtube: null };
      }
      const kept = await keepWritten(b, written, youtube);
      return { ...(await withPreflight(kept.batch)), request: written.request, next: null, youtube: kept.youtube };
    }),
  );
  app.post(
    "/api/batches/:id/words/keep",
    route(async (req) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      const b = await batchFor(user, p.id, { edit: true });
      const next = await heldWritten(b.id);
      if (!next) throw new HttpError(409, "There is no new version to keep.");
      const kept = await keepWritten(b, next, await tagsFor(user, b));
      return { ...(await withPreflight(kept.batch)), request: next.request, next: null, youtube: kept.youtube };
    }),
  );
  // The prompt holds the Page's instruction, which is the super admin's to see.
  app.get(
    "/api/batches/:id/words/prompt",
    route(async (req) => {
      const user = requireOwner(req);
      const p = parse(IdParam, req.params);
      const b = await batchFor(user, p.id);
      return { prompt: await writtenPrompt(b.id) };
    }),
  );

  // Stars for a caption the AI wrote: the person who asked for it, or the owner.
  app.put(
    "/api/captions/:id/rating",
    route(async (req) => {
      const user = requireUser(req);
      const p = parse(z.object({ id: z.uuid() }), req.params);
      const { rating } = parse(z.object({ rating: z.number().int().min(1).max(5).nullable() }).strict(), req.body);
      if (!(await rateCaption(p.id, rating, user))) throw new HttpError(404, "Caption not found.");
      return { rating };
    }),
  );

  app.get(
    "/api/batches/:id/slots",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      const b = await batchFor(requireUser(req), p.id);
      return suggestSlots(b.pageId, await timezoneFor(b.pageId));
    }),
  );

  app.post(
    "/api/batches/:id/publish",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      const body = parse(z.object({ mode: z.enum(["now", "schedule"]), scheduledFor: z.iso.datetime({ offset: true }).optional(), youtube: YouTubeAskSchema.nullish(), instagram: InstagramAskSchema.nullish() }).strict(), req.body);
      if (body.mode === "schedule" && !body.scheduledFor) throw new HttpError(400, "Pick a time to schedule.");
      return { batch: outward(await publish(p.id, body.mode === "schedule" ? body.scheduledFor! : null, undefined, body.youtube ?? null, body.instagram ?? null)) };
    }),
  );

  // "Repost" for a movie Facebook no longer has: a new movie with its words and thumbnail. See facebook/repost.ts.
  app.post(
    "/api/batches/:id/repost",
    route(async (req) => {
      const user = requireOwner(req);
      return { batch: outward(await repostRemoved(await batchFor(user, parse(IdParam, req.params).id), user.id)) };
    }),
  );

  app.post(
    "/api/batches/:id/post-now",
    route(async (req) => {
      requireOwner(req);
      return { batch: outward(await postScheduledNow(parse(IdParam, req.params).id)) };
    }),
  );

  // Next round of a regular-video upload. Safe to call repeatedly; a lease stops overlapping rounds.
  // What Facebook says about a posted movie (processing, ready, failed). Anyone who can see the movie may ask.
  app.get(
    "/api/batches/:id/facebook-status",
    route(async (req) => {
      const b = await batchFor(requireUser(req), parse(IdParam, req.params).id);
      return { status: await facebookStatus(b) };
    }),
  );

  app.post(
    "/api/batches/:id/publish/continue",
    route(async (req) => {
      requireOwner(req);
      const p = parse(IdParam, req.params);
      return { batch: outward(await continueUpload(p.id)) };
    }),
  );

  // Streams private files to signed-in users. Paths come from the database, never from the request.
  // Videos are served in pieces of at most MEDIA_PIECE bytes. A player asking for "bytes=0-" of a
  // multi-GB movie would otherwise stream the whole file through one function, using up its memory
  // (and Vercel's response limit). Players follow a 206 reply by asking for the next piece.
  const MEDIA_PIECE = 4 * 1024 ** 2;
  const mediaRange = async (kind: "video" | "thumbnail", path: string, header: unknown): Promise<string | undefined> => {
    const parsed = typeof header === "string" ? /^bytes=(\d*)-(\d*)$/.exec(header) : null;
    const m = parsed && (parsed[1] || parsed[2]) ? parsed : null; // "bytes=-" is not a range: treat as none
    if (kind !== "video") return m ? (header as string) : undefined;
    if (m && !m[1]) return `bytes=-${Math.min(Number(m[2]), MEDIA_PIECE)}`; // last N bytes
    if (!m) {
      // No Range header: small files go whole; large ones start with the first piece (206).
      const info = await blobInfo(path);
      if (info && info.size <= MEDIA_PIECE) return undefined;
    }
    const start = m ? Number(m[1]) : 0;
    const askedEnd = m?.[2] ? Number(m[2]) : Infinity;
    return `bytes=${start}-${Math.min(askedEnd, start + MEDIA_PIECE - 1)}`;
  };

  const sendMedia = (kind: "video" | "thumbnail") =>
    route(async (req, reply) => {
      const user = requireUser(req);
      const p = parse(IdParam, req.params);
      const b = await batchFor(user, p.id);
      const path = kind === "video" ? b.videoPath : b.thumbPath;
      if (!path) throw new HttpError(404, "File not found.");
      const range = await mediaRange(kind, path, req.headers.range);
      const r = await openBlob(path, range);
      if (!r) throw new HttpError(404, "File not found.");
      const h = r.headers;
      // The stored file may have been replaced since it was checked: only pass on a type this app accepts.
      const type = servableType(kind, h.get("content-type"));
      if (!type) {
        await r.stream.cancel().catch(() => undefined);
        throw new HttpError(404, "File not found.");
      }
      reply.header("content-type", type);
      for (const name of ["content-length", "content-range", "etag", "last-modified"]) {
        const v = h.get(name);
        if (v) reply.header(name, v);
      }
      // If this address is opened as a page, nothing in it may run or load.
      reply.header("content-security-policy", "default-src 'none'; sandbox");
      reply.header("accept-ranges", "bytes");
      reply.header("cache-control", "private, max-age=300");
      reply.code(r.status);
      return reply.send(Readable.fromWeb(r.stream as import("node:stream/web").ReadableStream));
    });
  app.get("/api/batches/:id/video", sendMedia("video"));
  app.get("/api/batches/:id/thumbnail", sendMedia("thumbnail"));

  // ---- Movie thumbnails: AI drafts and a finished thumbnail rendered in the browser ----------
  // Anyone who can see a movie can see its drafts; whoever can edit it (its uploader or the super
  // admin) can generate, delete and set one. Contributors share their Page's 20-a-day artwork cap.
  const MovieArtParams = z.object({ id: z.string().min(1).max(200), artId: z.string().uuid() });
  const movieDraft = async (req: FastifyRequest, edit: boolean) => {
    const user = requireUser(req);
    const p = parse(MovieArtParams, req.params);
    const b = await batchFor(user, p.id, { edit });
    const a = await getArtwork(p.artId);
    if (!a || a.batchId !== b.id) throw new HttpError(404, "Artwork not found.");
    return { b, a };
  };

  app.get(
    "/api/batches/:id/artwork",
    route(async (req) => {
      const b = await batchFor(requireUser(req), parse(IdParam, req.params).id);
      return { artwork: await listMovieArtwork(b.id) };
    }),
  );

  app.post(
    "/api/batches/:id/artwork",
    { bodyLimit: 4 * 1024 * 1024 }, // may carry a reference photo as base64; stays under Vercel's 4.5 MB request limit
    route(async (req, reply) => {
      const user = requireUser(req);
      const b = await batchFor(user, parse(IdParam, req.params).id, { edit: true });
      const body = parse(z.object({ model: ImageModelParam, aspect: z.enum(ASPECTS), ...ArtDirectionFields, reference: ArtworkReference.optional() }).strict(), req.body);
      if (!b.pageId) throw new HttpError(400, "Choose the Facebook Page for this movie first.");
      const movie = { id: b.id, pageId: b.pageId, title: b.title, description: b.description.trim() || b.caption || "", kind: b.format };
      const refs = await artworkReferences(body.reference, b.pageId, user.role === "owner");
      return { artwork: await generateMovieArtwork(movie, user.id, await pickModel(body.model), body.aspect, user.role === "owner", stopSignal(req, reply), body, refs) };
    }),
  );

  app.get(
    "/api/batches/:id/artwork/:artId/image",
    route(async (req, reply) => {
      const { a } = await movieDraft(req, false);
      const image = await artworkImage(a.id);
      if (!image) throw new HttpError(404, "Artwork image not found.");
      reply.header("content-type", imageMime(image) ?? "image/jpeg");
      reply.header("cache-control", "private, max-age=3600");
      return reply.send(image);
    }),
  );

  app.delete(
    "/api/batches/:id/artwork/:artId",
    route(async (req) => {
      const { a } = await movieDraft(req, true);
      await deleteArtwork(a.id);
      return { ok: true };
    }),
  );

  // The finished thumbnail (upload, video frame or AI draft, cropped and titled in the browser) as one JPEG.
  app.post(
    "/api/batches/:id/thumbnail-image",
    { bodyLimit: 4 * 1024 * 1024 }, // JPEG as base64; stays under Vercel's 4.5 MB request limit
    route(async (req) => {
      const user = requireUser(req);
      const b = await batchFor(user, parse(IdParam, req.params).id, { edit: true });
      const body = parse(
        z
          .object({
            jpeg: z
              .string()
              .min(100)
              .max(4_000_000)
              .regex(/^[A-Za-z0-9+/=]+$/),
            source: z.enum(["upload", "frame", "artwork"]),
            artworkId: z.string().uuid().optional(),
          })
          .strict(),
        req.body,
      );
      if (!storageReady()) throw new HttpError(503, "File storage is not set up yet. Ask the super admin to add the R2 settings.");
      const bytes = Buffer.from(body.jpeg, "base64");
      if (!isJpeg(bytes) || bytes.length > TITLED_MAX_BYTES) throw new HttpError(400, "The image is not a valid JPEG under 3 MB.");
      const NAMES = { upload: "uploaded image", frame: "video frame", artwork: "AI artwork" } as const;
      const key = newKey(b.id, `thumbnail-${body.source}.jpg`);
      await putObject(key, bytes, "image/jpeg");
      await deleteBlobs([b.thumbPath]);
      const updated = await updateBatch(b.id, { thumbPath: key, thumbName: `${NAMES[body.source]}.jpg` });
      if (body.source === "artwork" && body.artworkId) await markMovieArtworkUsed(b.id, body.artworkId);
      return withPreflight(updated);
    }),
  );

  // ---- Video thumbnails (owner): videos already on Facebook ------------------
  const VideoParams = z.object({ id: z.string().min(1).max(100), videoId: z.string().regex(/^\d{5,30}$/, "Invalid video id") });
  const ownedPage = async (req: FastifyRequest) => {
    requireOwner(req);
    const p = parse(VideoParams.pick({ id: true }), req.params);
    if (!(await getPage(p.id))) throw new HttpError(404, "Page not found.");
    return p.id;
  };

  app.get(
    "/api/pages/:id/videos",
    route(async (req) => {
      const pageId = await ownedPage(req);
      const query = parse(z.object({ kind: z.enum(["video", "reel"]).default("video"), after: z.string().max(500).optional() }), req.query);
      return listPageVideos(pageId, query.kind, query.after);
    }),
  );

  // One batch of older videos, searched by title and description. See facebook/videoSearch.ts.
  app.get(
    "/api/pages/:id/video-search",
    route(async (req) => {
      const pageId = await ownedPage(req);
      const query = parse(z.object({ kind: z.enum(["video", "reel"]), q: z.string().trim().min(1).max(100), after: z.string().max(500).optional() }), req.query);
      return searchVideos(pageId, query.kind, query.q, query.after);
    }),
  );

  // Pinned in this app, not on Facebook: the Page's own order for Content › Published. See facebook/pinnedVideos.ts.
  const PinKind = z.enum(["video", "reel"]);
  app.get(
    "/api/pages/:id/pinned-videos",
    route(async (req) => {
      const pageId = await ownedPage(req);
      return pinnedVideos(pageId, parse(z.object({ kind: PinKind.optional() }), req.query).kind);
    }),
  );
  app.put(
    "/api/pages/:id/videos/:videoId/pin",
    route(async (req) => {
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      await pinVideo(p.id, p.videoId, parse(z.object({ kind: PinKind }), req.body).kind, requireOwner(req).id);
      return { ok: true };
    }),
  );
  app.delete(
    "/api/pages/:id/videos/:videoId/pin",
    route(async (req) => {
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      await unpinVideo(p.id, p.videoId, parse(z.object({ kind: PinKind.optional() }), req.query).kind);
      return { ok: true };
    }),
  );

  // "Repost": the video becomes a new movie with the same file; the usual publish call posts it. See facebook/repost.ts.
  app.post(
    "/api/pages/:id/videos/:videoId/repost",
    route(async (req) => {
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      const body = parse(z.object({ kind: PinKind, title: z.string().trim().min(1).max(200), caption: z.string().trim().min(1).max(10_000) }).strict(), req.body);
      return { batch: outward(await prepareRepost(p.id, p.videoId, body, requireOwner(req).id)) };
    }),
  );

  // Movies Facebook holds until their time, from this app's records. Separate, so they show even when Facebook is slow.
  app.get(
    "/api/pages/:id/scheduled-videos",
    route(async (req) => {
      const pageId = await ownedPage(req);
      const query = parse(z.object({ kind: z.enum(["video", "reel"]).default("video") }), req.query);
      return { videos: await listScheduledVideos(pageId, query.kind) };
    }),
  );

  app.get(
    "/api/pages/:id/video-stats",
    route(async (req) => {
      const pageId = await ownedPage(req);
      const query = parse(
        z.object({ kind: z.enum(["video", "reel"]).default("video"), ids: z.string().regex(/^\d{5,30}(,\d{5,30}){0,49}$/, "Invalid video ids") }),
        req.query,
      );
      return { stats: await videoStats(pageId, query.kind, [...new Set(query.ids.split(","))]) };
    }),
  );

  app.get(
    "/api/pages/:id/videos/:videoId/play",
    route(async (req) => {
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      return { url: await videoPlayLink(p.id, p.videoId) };
    }),
  );

  // The video itself, through this server, so the thumbnail maker can copy frames from it.
  app.get(
    "/api/pages/:id/videos/:videoId/file",
    route(async (req, reply) => {
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      const r = await openPageVideo(p.id, p.videoId, req.headers.range);
      for (const name of ["content-type", "content-length", "content-range", "etag", "last-modified"]) {
        const v = r.headers.get(name);
        if (v) reply.header(name, v);
      }
      // If this address is opened as a page, nothing in it may run or load.
      reply.header("content-security-policy", "default-src 'none'; sandbox");
      reply.header("accept-ranges", "bytes");
      reply.header("cache-control", "private, max-age=300");
      reply.code(206);
      return reply.send(Readable.fromWeb(r.body as import("node:stream/web").ReadableStream));
    }),
  );

  app.get(
    "/api/pages/:id/videos/:videoId/frames",
    route(async (req) => {
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      return { frames: await listFrames(p.id, p.videoId) };
    }),
  );

  app.post(
    "/api/pages/:id/videos/:videoId/frame",
    route(async (req) => {
      const user = requireOwner(req);
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      const body = parse(z.object({ frameId: z.string().regex(/^[\w.:-]{1,120}$/) }).strict(), req.body);
      return applyFrame(p.id, p.videoId, body.frameId, user.id);
    }),
  );

  app.post(
    "/api/pages/:id/videos/:videoId/image",
    { bodyLimit: 4 * 1024 * 1024 }, // JPEG as base64; stays under Vercel's 4.5 MB request limit
    route(async (req) => {
      const user = requireOwner(req);
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      const body = parse(
        z
          .object({
            jpeg: z
              .string()
              .min(100)
              .max(4_000_000)
              .regex(/^[A-Za-z0-9+/=]+$/),
            // What it is, for the thumbnail results. Pages opened before this existed don't send it.
            kind: z.enum(["upload", "frame", "frame_text"]).default("upload"),
          })
          .strict(),
        req.body,
      );
      return applyUploaded(p.id, p.videoId, Buffer.from(body.jpeg, "base64"), body.kind, user.id);
    }),
  );

  app.get(
    "/api/pages/:id/videos/:videoId/artwork",
    route(async (req) => {
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      return { artwork: await listArtwork(p.id, p.videoId) };
    }),
  );

  app.post(
    "/api/pages/:id/videos/:videoId/artwork",
    { bodyLimit: 4 * 1024 * 1024 }, // may carry a reference photo as base64; stays under Vercel's 4.5 MB request limit
    route(async (req, reply) => {
      const user = requireOwner(req);
      await ownedPage(req);
      const p = parse(VideoParams, req.params);
      const body = parse(z.object({ kind: z.enum(["video", "reel"]), model: ImageModelParam, aspect: z.enum(ASPECTS).optional(), ...ArtDirectionFields, reference: ArtworkReference.optional() }).strict(), req.body);
      return {
        artwork: await generateArtwork(
          p.id,
          p.videoId,
          body.kind,
          user.id,
          await pickModel(body.model),
          body.aspect,
          user.role === "owner",
          stopSignal(req, reply),
          body,
          await artworkReferences(body.reference, p.id, user.role === "owner"),
        ),
      };
    }),
  );

  // The same drawer for a video on the Page's YouTube channel. Drafts are rated, shown and deleted by the routes below.
  const ChannelVideoParams = z.object({ id: z.string().min(1).max(100), videoId: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/, "Invalid video id") });
  app.get(
    "/api/pages/:id/youtube/videos/:videoId/artwork",
    route(async (req) => {
      await ownedPage(req);
      const p = parse(ChannelVideoParams, req.params);
      return { artwork: await channelArtwork(p.id, p.videoId) };
    }),
  );
  app.post(
    "/api/pages/:id/youtube/videos/:videoId/artwork",
    { bodyLimit: 4 * 1024 * 1024 }, // may carry a reference photo as base64; stays under Vercel's 4.5 MB request limit
    route(async (req, reply) => {
      const user = requireOwner(req);
      await ownedPage(req);
      const p = parse(ChannelVideoParams, req.params);
      const body = parse(z.object({ kind: z.enum(["video", "reel"]), model: ImageModelParam, aspect: z.enum(ASPECTS).optional(), ...ArtDirectionFields, reference: ArtworkReference.optional() }).strict(), req.body);
      return {
        artwork: await generateForChannelVideo(p.id, p.videoId, body.kind, user.id, await pickModel(body.model), body.aspect, stopSignal(req, reply), body, await artworkReferences(body.reference, p.id, true)),
      };
    }),
  );
  app.post(
    "/api/pages/:id/youtube/videos/:videoId/artwork/:artId/use",
    { bodyLimit: 4 * 1024 * 1024 }, // titled JPEG as base64
    route(async (req) => {
      const user = requireOwner(req);
      await ownedPage(req);
      const p = parse(ChannelVideoParams.extend({ artId: z.string().uuid() }), req.params);
      const body = parse(z.object({ titledJpeg: z.string().max(4_000_000).regex(/^[A-Za-z0-9+/=]+$/).optional() }).strict(), req.body ?? {});
      await throttle(`youtube-thumbnail:${user.id}`, 30, 60);
      await useChannelArtwork(p.id, p.videoId, p.artId, body.titledJpeg ? Buffer.from(body.titledJpeg, "base64") : undefined);
      return { ok: true };
    }),
  );

  app.post(
    "/api/artwork/:id/rating",
    route(async (req) => {
      requireOwner(req);
      const p = parse(z.object({ id: z.string().uuid() }), req.params);
      const body = parse(z.object({ rating: z.number().int().min(1).max(5).nullable() }).strict(), req.body);
      if (!(await getArtwork(p.id))) throw new HttpError(404, "Artwork not found.");
      return { artwork: await rateArtwork(p.id, body.rating) };
    }),
  );

  app.delete(
    "/api/artwork/:id",
    route(async (req) => {
      requireOwner(req);
      const p = parse(z.object({ id: z.string().uuid() }), req.params);
      if (!(await getArtwork(p.id))) throw new HttpError(404, "Artwork not found.");
      await deleteArtwork(p.id);
      return { ok: true };
    }),
  );

  app.get(
    "/api/image-models/ratings",
    route(async (req) => {
      requireOwner(req);
      return { ratings: await modelRatings() };
    }),
  );

  app.get(
    "/api/artwork/:id/image",
    route(async (req, reply) => {
      requireOwner(req);
      const p = parse(z.object({ id: z.string().uuid() }), req.params);
      const a = await getArtwork(p.id);
      if (!a) throw new HttpError(404, "Artwork not found.");
      const image = await artworkImage(a.id);
      if (!image) throw new HttpError(404, "Artwork image not found.");
      reply.header("content-type", imageMime(image) ?? "image/jpeg");
      reply.header("cache-control", "private, max-age=3600");
      return reply.send(image);
    }),
  );

  app.post(
    "/api/artwork/:id/apply",
    { bodyLimit: 4 * 1024 * 1024 }, // titled JPEG as base64; stays under Vercel's 4.5 MB request limit
    route(async (req) => {
      const user = requireOwner(req);
      const p = parse(z.object({ id: z.string().uuid() }), req.params);
      const body = parse(
        z
          .object({
            titledJpeg: z
              .string()
              .max(4_000_000)
              .regex(/^[A-Za-z0-9+/=]+$/)
              .optional(),
          })
          .strict(),
        req.body ?? {},
      );
      return applyArtwork(p.id, user.id, body.titledJpeg ? Buffer.from(body.titledJpeg, "base64") : undefined);
    }),
  );

  // ---- Settings (owner) ----------------------------------------------------
  app.get(
    "/api/settings",
    route(async (req) => {
      requireOwner(req);
      return { settings: await getSettings(), defaultInstruction: defaultSystemInstruction() };
    }),
  );

  app.put(
    "/api/settings",
    route(async (req) => {
      requireOwner(req);
      const body = parse(SettingsSchema.partial().strict(), req.body);
      return { settings: await saveSettings(body) };
    }),
  );

  // Artwork models: everyone who can make artwork reads the picker; only the owner edits the list.
  app.get(
    "/api/image-models",
    route(async (req) => {
      requireUser(req);
      return await imageModelsForPicker();
    }),
  );

  app.get(
    "/api/settings/image-models",
    route(async (req) => {
      requireOwner(req);
      return await imageModelsForSettings();
    }),
  );

  app.put(
    "/api/settings/image-models/default",
    route(async (req) => {
      requireOwner(req);
      await setDefaultImageModel(parse(z.object({ id: z.string().trim().min(1).max(100) }).strict(), req.body).id);
      return await imageModelsForPicker();
    }),
  );

  app.get(
    "/api/settings/image-models/catalog",
    route(async (req) => {
      requireOwner(req);
      return { models: await imageModelCatalog() };
    }),
  );

  app.put(
    "/api/settings/image-models",
    route(async (req) => {
      requireOwner(req);
      await saveImageModelList(parse(ImageModelListSchema, req.body));
      return await imageModelsForSettings();
    }),
  );

  app.get(
    "/api/settings/gateway-models",
    route(async (req) => {
      requireOwner(req);
      const [list, ratings] = await Promise.all([textModels(), textModelRatings()]);
      return { models: list?.models ?? null, others: list?.others ?? [], ratings };
    }),
  );

  /** Apart from the list, because reading every model's speed takes a few seconds the first time in an hour. */
  app.get(
    "/api/settings/gateway-speeds",
    route(async (req) => {
      requireOwner(req);
      const list = await textModels();
      const [speeds] = await Promise.all([modelSpeeds(list?.models.map((m) => m.id) ?? []), timeUntimed()]);
      return { speeds, own: await textModelTimes() };
    }),
  );

  // This workspace's own AI keys. Owner only; a key is never sent back, only its last 4 characters.
  app.get(
    "/api/settings/ai-keys",
    route(async (req) => {
      requireOwner(req);
      return { keys: await aiKeys() };
    }),
  );

  app.put(
    "/api/settings/ai-keys/:provider",
    route(async (req, reply) => {
      requireOwner(req);
      const { provider } = parse(z.object({ provider: z.enum(AI_PROVIDERS) }), req.params);
      const { key } = parse(KeyBody, req.body);
      // Cancelled while the provider was being asked: nothing is saved.
      const stop = stopSignal(req, reply);
      if (key) await mustWork(provider, key, stop);
      if (stop.aborted) throw new HttpError(499, "Cancelled. Nothing was saved.");
      await setWorkspaceKey(provider, key);
      const keys = await aiKeys();
      // A workspace whose default AI has no key starts using the one it just added.
      let { aiProvider } = await getSettings();
      if (key && !keys.find((k) => k.provider === aiProvider)?.source) ({ aiProvider } = await saveSettings({ aiProvider: provider }));
      return { keys, aiProvider };
    }),
  );

  app.get(
    "/api/settings/ollama-models",
    route(async (req) => {
      requireOwner(req);
      return ollamaInfo();
    }),
  );

  // ---- Users (owner) -------------------------------------------------------
  app.get(
    "/api/users",
    route(async (req) => {
      requireOwner(req);
      const users = await listUsers();
      return Promise.all(users.map(async (u) => ({ ...u, usage: await usageToday(u.id) })));
    }),
  );

  app.get(
    "/api/access-requests",
    route(async (req) => {
      requirePlatformAdmin(req);
      return listAccessRequests();
    }),
  );

  app.delete(
    "/api/access-requests/:id",
    route(async (req) => {
      requirePlatformAdmin(req);
      await declineRequest(parse(UserIdParam, req.params).id);
      return { ok: true };
    }),
  );

  const PageIds = z.array(z.string().min(1).max(64)).max(50);
  const Limits = { uploadsPerDay: z.number().int().min(0).max(500), aiPerDay: z.number().int().min(0).max(2000) };

  app.post(
    "/api/users",
    route(async (req) => {
      const owner = requireOwner(req);
      const body = parse(
        z
          .object({ email: z.email().max(254), name: z.string().trim().max(80), pageIds: PageIds, ...Limits })
          .partial({ uploadsPerDay: true, aiPerDay: true })
          .strict(),
        req.body,
      );
      return inviteUser({ ...body, role: "contributor" }, owner);
    }),
  );

  app.patch(
    "/api/users/:id",
    route(async (req) => {
      requireOwner(req);
      const p = parse(UserIdParam, req.params);
      const body = parse(
        z
          .object({ name: z.string().trim().max(80), status: z.enum(["active", "disabled"]), pageIds: PageIds, ...Limits })
          .partial()
          .strict(),
        req.body,
      );
      return updateUser(p.id, body);
    }),
  );

  app.post(
    "/api/users/:id/resend",
    route(async (req) => {
      const owner = requireOwner(req);
      const p = parse(UserIdParam, req.params);
      if (!(await getUser(p.id))) throw new HttpError(404, "User not found.");
      await resendInvite(p.id, owner);
      return { ok: true };
    }),
  );
}
