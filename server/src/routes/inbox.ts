import { waitUntil } from "@vercel/functions";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { handleMessage } from "../automation/run.js";
import { canUsePage, consume, requireOwner, requirePage, requireUser } from "../auth.js";
import { inPageWorkspace } from "../workspace.js";
import { config } from "../config.js";
import { graphPost } from "../facebook/graph.js";
import { getPage, getPageToken } from "../facebook/pages.js";
import { chatComments } from "../inbox/commentChat.js";
import { draftPromptPreview, draftReply } from "../inbox/draft.js";
import { insightInput, readInsight } from "../inbox/insight.js";
import { listSavedReplies, SAVED_LIMITS, saveSavedReplies } from "../inbox/savedReplies.js";
import { likeComment, replyPhoto, replyToComment, sendMessage, setCommentHidden } from "../inbox/send.js";
import {
  applyEvents,
  clearDraft,
  countsByPage,
  facebookCounts,
  getDraft,
  getItem,
  getNotes,
  chatStyleState,
  getThread,
  inboxCounts,
  insightState,
  listItems,
  listThreads,
  markRead,
  personStats,
  saveDraft,
  saveNotes,
  syncState,
  type Thread,
  type ThreadKind,
} from "../inbox/store.js";
import { timezoneFor } from "../pageSettings.js";
import { replyOnYouTube, syncYouTubeComments, YOUTUBE_REPLY_MAX, youtubeInbox } from "../youtube/comments.js";
import { hideOnInstagram, instagramInbox, replyOnInstagram, syncInstagramComments } from "../instagram/comments.js";
import { friendlyError, InboxError, isPermissionError, NEEDED_PERMISSIONS, safetySync, syncInbox } from "../inbox/sync.js";
import { checkReadable, theirWriting, translateDraft, translateMessage } from "../inbox/translate.js";
import { agentWindowLeftMs, fillReply, LIMITS, replyMax, windowLeftMs } from "../inbox/text.js";
import { parseWebhook, verifyChallenge, verifySignature } from "../inbox/webhook.js";
import { setAppSecret, webhookSecrets, webhookSetup } from "../inbox/webhookConfig.js";
import type { User } from "../auth.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";

/**
 * The Inbox: Messenger chats and Page comments for one Page, with AI-drafted replies a person edits and sends.
 * The owner can use every Page; contributors only the Pages assigned to them (checked on every route, including
 * by thread or item id). Nothing is ever sent without a person pressing Send or Reply.
 */
const PageParam = z.object({ id: z.string().min(1).max(64) });
const Uuid = z.object({ id: z.uuid() });
const Kind = z.enum(["message", "comment"]);

export async function inboxRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        if (error instanceof InboxError) return reply.code(error.status).send({ error: error.message });
        return errorReply(reply, error);
      }
    };

  /** A signed-in person and a Page they may use. */
  const pageFor = async (req: FastifyRequest) => {
    const user = requireUser(req);
    const { id } = parse(PageParam, req.params);
    requirePage(user, id);
    const page = await getPage(id);
    if (!page) throw new HttpError(404, "Page not found.");
    return { user, page };
  };
  /** A thread on a Page the person may use. Others' threads look missing, not forbidden. */
  const threadFor = async (req: FastifyRequest): Promise<{ user: User; thread: Thread }> => {
    const user = requireUser(req);
    const thread = await getThread(parse(Uuid, req.params).id);
    // YouTube and Instagram are the super admin's (role table in DEPLOY.md): their comments look missing to everyone else.
    if (!thread || !canUsePage(user, thread.pageId) || (thread.source !== "facebook" && !sees(user))) throw new HttpError(404, "Conversation not found.");
    return { user, thread };
  };
  /** A message or comment on a Page the person may use. */
  const anyItemFor = async (req: FastifyRequest, missing: string) => {
    const user = requireUser(req);
    const item = await getItem(parse(Uuid, req.params).id);
    const thread = item ? await getThread(item.threadId) : null;
    if (!item || !thread || !canUsePage(user, thread.pageId) || (thread.source !== "facebook" && !sees(user))) throw new HttpError(404, missing);
    return { user, item, thread };
  };
  const itemFor = async (req: FastifyRequest) => {
    const { user, item, thread } = await anyItemFor(req, "Comment not found.");
    if (thread.kind !== "comment") throw new HttpError(400, "Only comments can be liked or hidden.");
    if (thread.source === "youtube") throw new HttpError(400, "YouTube comments can't be liked or hidden from here.");
    if (item.fromPage) throw new HttpError(400, "This is the Page's own comment.");
    return { user, item, thread };
  };

  /** YouTube's and Instagram's comments are shown to the super admin only. */
  const sees = (user: User) => user.role === "owner";
  const listing = async (user: User, pageId: string, connected: boolean, kind: ThreadKind) => {
    const [youtube, instagram] = kind === "comment" && sees(user) ? await Promise.all([youtubeInbox(pageId), instagramInbox(pageId)]) : [null, null];
    const [threads, counts, sync] = await Promise.all([listThreads(pageId, kind, 200, [...(youtube ? ["youtube" as const] : []), ...(instagram ? ["instagram" as const] : [])]), inboxCounts(pageId, sees(user)), syncState(pageId, kind)]);
    return { kind, threads, counts, connected, sync: { ...sync, permissions: NEEDED_PERMISSIONS[kind] }, youtube, instagram };
  };
  /** The channel's and the account's comments, read again when that is due. Their problems are kept in what the list says. */
  const tryOthers = async (req: FastifyRequest, user: User, pageId: string, kind: ThreadKind, force: boolean) => {
    if (kind !== "comment" || !sees(user)) return;
    const minSeconds = force ? 10 : 60;
    await Promise.all([
      syncYouTubeComments(pageId, { minSeconds }).catch((e: unknown) => req.log.error(e)),
      syncInstagramComments(pageId, { minSeconds, ...(force ? { reread: 120 } : {}) }).catch((e: unknown) => req.log.error(e)),
    ]);
  };

  /** Runs a sync, logging (not failing the request) when our own side breaks; Facebook problems are in the sync state. */
  const trySync = async (req: FastifyRequest, pageId: string, kind: ThreadKind, force: boolean) => {
    try {
      await syncInbox(pageId, kind, { force });
    } catch (e) {
      req.log.error(e);
    }
  };

  const threadDetail = async (thread: Thread) => {
    const [items, draft, notes, person, insight, chatStyle, replies, page] = await Promise.all([
      listItems(thread.id),
      getDraft(thread.id),
      getNotes(thread.pageId, thread.personId),
      personStats(thread.pageId, thread.personId),
      insightState(thread.pageId, thread.personId),
      timezoneFor(thread.pageId).then((tz) => chatStyleState(thread.pageId, thread.personId, tz)),
      listSavedReplies(thread.pageId),
      getPage(thread.pageId),
    ]);
    const savedReplies = replies.map((r) => ({ id: r.id, name: r.name, text: fillReply(r.text, { person: thread.personName, page: page?.name ?? "" }) }));
    return { thread, items, comments: await chatComments(thread, items), draft, notes, person, insight, chatStyle, savedReplies, replyWindowMs: thread.kind === "message" ? windowLeftMs(thread.lastFanAt) : null,
      agentWindowMs: thread.kind === "message" ? agentWindowLeftMs(thread.lastFanAt) : null };
  };

  // ---- Counts for the icons and the Page switcher ---------------------------------------------
  // `page` is the Page on screen; it only decides what the safety sync looks at first.
  app.get(
    "/api/inbox/counts",
    route(async (req) => {
      const user = requireUser(req);
      const { page } = parse(z.object({ page: z.string().max(64).optional() }), req.query);
      const all = await countsByPage(user.pageIds);
      const pages = sees(user) ? all : Object.fromEntries(Object.entries(all).map(([id, c]) => [id, facebookCounts(c)]));
      // Not awaited: the counts answer at once, and whatever the sync finds is in the next ones.
      const work = safetySync(Object.keys(pages), page && pages[page] ? [page] : []).catch((e) => req.log.error(e));
      if (config.isVercel) waitUntil(work);
      return { v: 1, live: config.liveSocket, pages };
    }),
  );

  // ---- Lists ------------------------------------------------------------------------------
  app.get(
    "/api/pages/:id/inbox",
    route(async (req) => {
      const { user, page } = await pageFor(req);
      // sync=0: what is stored, without waiting for Facebook (a live update already said something changed).
      const { kind, sync } = parse(z.object({ kind: Kind.default("message"), sync: z.enum(["0", "1"]).default("1") }), req.query);
      if (sync === "1") await Promise.all([page.connected ? trySync(req, page.id, kind, false) : null, tryOthers(req, user, page.id, kind, false)]); // each skips itself when synced in the last minute
      return listing(user, page.id, page.connected, kind);
    }),
  );

  app.post(
    "/api/pages/:id/inbox/refresh",
    route(async (req) => {
      const { user, page } = await pageFor(req);
      const { kind } = parse(z.object({ kind: Kind }).strict(), req.body);
      await Promise.all([page.connected ? trySync(req, page.id, kind, true) : null, tryOthers(req, user, page.id, kind, true)]);
      return listing(user, page.id, page.connected, kind);
    }),
  );

  // ---- One thread -------------------------------------------------------------------------
  app.get(
    "/api/inbox/threads/:id",
    route(async (req) => {
      const { thread } = await threadFor(req);
      if (thread.unread) await markRead(thread.id);
      return threadDetail({ ...thread, unread: false });
    }),
  );

  app.put(
    "/api/inbox/threads/:id/draft",
    route(async (req) => {
      const { user, thread } = await threadFor(req);
      const { text } = parse(z.object({ text: z.string().max(LIMITS.comment) }).strict(), req.body);
      return { draft: await saveDraft(thread.id, text, user.id) };
    }),
  );

  app.delete(
    "/api/inbox/threads/:id/draft",
    route(async (req) => {
      const { thread } = await threadFor(req);
      await clearDraft(thread.id);
      return { ok: true };
    }),
  );

  app.post(
    "/api/inbox/threads/:id/draft",
    route(async (req, reply) => {
      const { user, thread } = await threadFor(req);
      const body = parse(
        z
          .object({
            instruction: z.string().trim().max(LIMITS.instruction).optional(),
            current: z.string().max(LIMITS.comment).optional(),
          })
          .strict(),
        req.body,
      );
      await consume(user, "ai");
      return draftReply(thread, user.id, body, stopSignal(req, reply));
    }),
  );

  // "Show prompt": the instructions the AI would get, so nothing about a draft is hidden. Free: no AI call.
  app.post(
    "/api/inbox/threads/:id/draft/prompt",
    route(async (req) => {
      const { thread } = await threadFor(req);
      const body = parse(
        z.object({ instruction: z.string().trim().max(LIMITS.instruction).optional(), current: z.string().max(LIMITS.comment).optional() }).strict(),
        req.body,
      );
      return draftPromptPreview(thread, body);
    }),
  );

  // ---- Translation: one AI request each, only when someone presses the button --------------------
  // A person's message, for the team to read. Nothing is stored.
  app.post(
    "/api/inbox/items/:id/translate",
    route(async (req, reply) => {
      const { user, item, thread } = await anyItemFor(req, "Message not found.");
      checkReadable(item); // refuses before anything is spent
      await consume(user, "ai");
      return translateMessage(thread, item.text, stopSignal(req, reply));
    }),
  );

  // The draft, into the language the person writes in. It becomes the draft; nothing is sent.
  app.post(
    "/api/inbox/threads/:id/draft/translate",
    route(async (req, reply) => {
      const { user, thread } = await threadFor(req);
      const { text } = parse(z.object({ text: z.string().trim().min(1, "Write a reply first.").max(replyMax(thread)) }).strict(), req.body);
      const theirs = await theirWriting(thread, text);
      await consume(user, "ai");
      return translateDraft(thread, user.id, text, theirs, stopSignal(req, reply));
    }),
  );

  app.put(
    "/api/inbox/threads/:id/notes",
    route(async (req) => {
      const { user, thread } = await threadFor(req);
      const { notes, readThrough } = parse(z.object({ notes: z.string().max(LIMITS.notes), readThrough: z.iso.datetime().optional() }).strict(), req.body);
      if (!thread.personId) throw new HttpError(409, "Facebook didn't say who this is, so notes can't be kept for them.");
      await saveNotes(thread.pageId, thread.personId, notes, user.id, readThrough);
      return { ok: true, insight: await insightState(thread.pageId, thread.personId) };
    }),
  );

  // "Read the chat": the AI describes how the person chats (saved at once) and proposes notes; those are saved by the route above when the person presses Keep.
  app.post(
    "/api/inbox/threads/:id/insight",
    route(async (req, reply) => {
      const { user, thread } = await threadFor(req);
      // YouTube's rules don't allow making new data about people from its data (docs/youtube.md). Instagram's people are treated the same.
      if (thread.source !== "facebook") throw new HttpError(400, thread.source === "instagram" ? "The AI doesn't read Instagram commenters. You can still write notes yourself." : "The AI doesn't read YouTube commenters. You can still write notes yourself.");
      const input = await insightInput(thread); // refuses a short or unchanged chat before anything is spent
      await consume(user, "ai");
      return readInsight(thread, input, stopSignal(req, reply));
    }),
  );

  // ---- Saved replies: kept by the super admin, used by everyone who can reply on the Page (in each thread) --------
  app.get(
    "/api/pages/:id/saved-replies",
    route(async (req) => {
      requireOwner(req);
      const { page } = await pageFor(req);
      return { replies: await listSavedReplies(page.id) };
    }),
  );

  app.put(
    "/api/pages/:id/saved-replies",
    route(async (req) => {
      const user = requireOwner(req);
      const { page } = await pageFor(req);
      const reply = z.object({
        name: z.string().trim().min(1, "Give the reply a name.").max(SAVED_LIMITS.name),
        text: z.string().trim().min(1, "Write the reply.").max(SAVED_LIMITS.text),
      });
      const { replies } = parse(z.object({ replies: z.array(reply).max(SAVED_LIMITS.count, `A Page can have ${SAVED_LIMITS.count} saved replies.`) }).strict(), req.body);
      return { replies: await saveSavedReplies(page.id, replies, user.id) };
    }),
  );

  app.post(
    "/api/inbox/threads/:id/send",
    route(async (req) => {
      const { user, thread } = await threadFor(req);
      const max = thread.source === "youtube" ? YOUTUBE_REPLY_MAX : replyMax(thread);
      const { text, imageId } = parse(
        z.object({ text: z.string().trim().max(max), imageId: z.uuid().optional() }).strict().refine((b) => b.text || b.imageId, "Write a reply first."),
        req.body,
      );
      // Assets belongs to the super admin (role table in DEPLOY.md), so attaching from it does too.
      if (imageId) requireOwner(req);
      if (thread.source === "youtube") {
        if (imageId) throw new HttpError(400, "A YouTube reply is text only.");
        await replyOnYouTube(thread, text, user);
        return { ...(await threadDetail((await getThread(thread.id))!)), warning: null };
      }
      if (thread.source === "instagram") {
        if (imageId) throw new HttpError(400, "An Instagram reply is text only.");
        await replyOnInstagram(thread, text, user);
        return { ...(await threadDetail((await getThread(thread.id))!)), warning: null };
      }
      const photo = imageId ? await replyPhoto(imageId, thread.pageId) : undefined;
      let warning: string | null = null;
      if (thread.kind === "message") ({ warning } = await sendMessage(thread, text, user, photo));
      else await replyToComment(thread, text, user, photo);
      return { ...(await threadDetail((await getThread(thread.id))!)), warning };
    }),
  );

  // ---- Comment actions -------------------------------------------------------------------
  app.post(
    "/api/inbox/items/:id/hide",
    route(async (req) => {
      const { item, thread } = await itemFor(req);
      const { hidden } = parse(z.object({ hidden: z.boolean() }).strict(), req.body);
      await (thread.source === "instagram" ? hideOnInstagram : setCommentHidden)(thread.pageId, item, hidden);
      return threadDetail((await getThread(thread.id))!);
    }),
  );

  app.post(
    "/api/inbox/items/:id/like",
    route(async (req) => {
      const { item, thread } = await itemFor(req);
      if (thread.source === "instagram") throw new HttpError(400, "Instagram doesn't let apps like a comment.");
      if (!item.liked) await likeComment(thread.pageId, item);
      return threadDetail(thread);
    }),
  );

  // ---- Webhook setup per Page (owner): each Page may come from its own Meta app ----------------
  app.get(
    "/api/pages/:id/inbox/webhook",
    route(async (req) => {
      requireOwner(req);
      const { page } = await pageFor(req);
      const setup = await webhookSetup(page.id);
      if (!setup) throw new HttpError(404, "Page not found.");
      return { callbackUrl: `${config.appUrl}/api/webhooks/meta/${encodeURIComponent(page.id)}`, ...setup };
    }),
  );

  app.put(
    "/api/pages/:id/inbox/webhook",
    route(async (req) => {
      requireOwner(req);
      const { page } = await pageFor(req);
      // Meta app secrets are 32 hex characters; allow some slack but nothing that isn't a plain token.
      const { appSecret } = parse(z.object({ appSecret: z.string().trim().regex(/^[A-Za-z0-9]{16,128}$/, "That doesn't look like a Meta app secret.").nullable() }).strict(), req.body);
      await setAppSecret(page.id, appSecret);
      return { ok: true, hasAppSecret: !!appSecret };
    }),
  );

  // ---- Webhook subscription (owner) ------------------------------------------------------
  app.post(
    "/api/pages/:id/inbox/subscribe",
    route(async (req) => {
      requireOwner(req);
      const { page } = await pageFor(req);
      const token = await getPageToken(page.id);
      if (!token) throw new HttpError(409, "This Page has no token. Connect it in Settings.");
      try {
        await graphPost(`${page.id}/subscribed_apps`, token, { subscribed_fields: "messages,message_echoes,feed" });
      } catch (e) {
        if (isPermissionError(e)) throw new HttpError(403, "Facebook refused: the Page token needs pages_manage_metadata.");
        throw new HttpError(502, friendlyError(e));
      }
      return { ok: true };
    }),
  );

  // ---- Meta webhook (public; see PUBLIC in app.ts) ------------------------------------------
  // Its own plugin so the raw-body JSON parser applies to the webhook only: the signature covers the exact bytes.
  await app.register(async (hook) => {
    hook.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

    const PageParam = z.object({ pageId: z.string().regex(/^\d{1,32}$/) });

    hook.get("/api/webhooks/meta/:pageId", async (req, reply) => {
      const p = PageParam.safeParse(req.params);
      const secrets = p.success ? await webhookSecrets(p.data.pageId) : null;
      const challenge = verifyChallenge((req.query ?? {}) as Record<string, unknown>, secrets?.verifyToken ?? undefined);
      if (challenge === null) return reply.code(403).send({ error: "Forbidden." });
      return reply.type("text/plain").send(challenge);
    });

    hook.post("/api/webhooks/meta/:pageId", async (req, reply) => {
      const p = PageParam.safeParse(req.params);
      const secrets = p.success ? await webhookSecrets(p.data.pageId) : null;
      const raw = Buffer.isBuffer(req.body) ? req.body : null;
      if (!p.success || !raw || !verifySignature(raw, req.headers["x-hub-signature-256"], secrets?.appSecret ?? undefined)) {
        return reply.code(403).send({ error: "Forbidden." });
      }
      let body: unknown;
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        return reply.code(400).send({ error: "Invalid JSON." });
      }
      // Meta retries and eventually disables a webhook that keeps failing, so a storage problem is logged, not returned.
      try {
        // A Page's secret vouches for that Page only: events for any other Page in the payload are ignored.
        await inPageWorkspace(p.data.pageId, async () => {
          const messages = await applyEvents(parseWebhook(body).filter((e) => e.pageId === p.data.pageId));
          // Meta gets its answer now; the automation works on afterwards, once per message.
          const work = Promise.all(messages.map((m) => handleMessage(m).catch((e) => req.log.error(e))));
          if (config.isVercel) waitUntil(work);
        });
      } catch (e) {
        req.log.error(e);
      }
      return reply.code(200).send("EVENT_RECEIVED");
    });
  });
}
