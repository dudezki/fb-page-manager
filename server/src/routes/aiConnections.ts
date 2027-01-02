import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { decline, getAction, listActions, dropReplies, type Action } from "../aiApps/actions.js";
import { SCOPE_WORDS, SCOPES, TOOL_NAMES, TOOLS, type ToolName } from "../aiApps/catalog.js";
import { approveRequest, checkRequest, getConnection, listConnections, mcpUrl, OAuthProblem, returnTo, revokeConnection, updateConnection } from "../aiApps/connections.js";
import { AiToolError, permissions, tokenStatus } from "../aiApps/facebook.js";
import { mediaBytes, mediaOf, MediaError } from "../aiApps/media.js";
import { checkSeen, moveToInbox, waitingChat } from "../aiApps/messages.js";
import { approveGroup, declineGroup, getGroup, retryGroup, stopGroup, viewOf } from "../aiApps/groups.js";
import { approve, messageOf } from "../aiApps/perform.js";
import { requireOwner, throttle, type User } from "../auth.js";
import { openBlob, servableType } from "../batches/media.js";
import { listPages } from "../facebook/pages.js";
import { InboxError } from "../inbox/sync.js";
import { instagramOpen } from "../instagram/access.js";
import { youtubeOpen } from "../youtube/access.js";
import { errorReply, HttpError, parse } from "./api.js";

/**
 * The person's side of AI apps: saying yes to a connection, what each may do, what waits for approval, and the log.
 * Super admin only, like publishing itself (role table in DEPLOY.md).
 */

const Id = z.object({ id: z.uuid() });
const Request_ = z.object({
  response_type: z.string().max(40),
  client_id: z.string().max(500),
  redirect_uri: z.string().max(500),
  code_challenge: z.string().max(200),
  code_challenge_method: z.string().max(20),
  resource: z.string().max(500).optional(),
  scope: z.string().max(500).optional(),
  state: z.string().max(2000).optional(),
});
const PageIds = z.array(z.string().max(64)).max(200);
const Scopes = z.array(z.enum(SCOPES)).max(SCOPES.length);
const ApproveIn = z.enum(["chat", "app"]);
/** YouTube's and Instagram's permissions only show where each is switched on. */
const offered = () => SCOPES.filter((s) => (!s.startsWith("youtube:") || youtubeOpen()) && (!s.startsWith("instagram:") || instagramOpen()));

export async function aiConnectionRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        if (error instanceof OAuthProblem) return reply.code(400).send({ error: error.message });
        if (error instanceof MediaError) return reply.code(404).send({ error: error.message });
        if (error instanceof AiToolError) return reply.code(409).send({ error: error.message });
        if (error instanceof InboxError) return reply.code(error.status).send({ error: error.message });
        return errorReply(reply, error);
      }
    };
  const connectionOf = async (req: FastifyRequest) => {
    const c = await getConnection(parse(Id, req.params).id);
    if (!c) throw new HttpError(404, "Connection not found.");
    return c;
  };
  const actionOf = async (req: FastifyRequest): Promise<Action> => {
    const a = await getAction(parse(Id, req.params).id);
    if (!a || !a.expiresAt) throw new HttpError(404, "Request not found.");
    return a;
  };
  const myPages = async (ids: string[]) => (await listPages()).filter((p) => ids.includes(p.id)).map((p) => ({ id: p.id, name: p.name, connected: p.connected, needsReconnect: p.needsReconnect }));

  // ---- Saying yes ----
  /** What the consent page shows. Checked again when the person answers. */
  app.post(
    "/api/ai-connections/request",
    route(async (req) => {
      const user = requireOwner(req);
      const r = parse(Request_, req.body);
      await throttle(`ai-connect:${user.id}`, 30, 10);
      const client = await checkRequest(r);
      const asked = SCOPES.filter((s) => r.scope?.split(" ").includes(s));
      return { app: { name: client.name, host: client.host }, scopes: offered().map((id) => ({ id, ...SCOPE_WORDS[id], asked: !asked.length || asked.includes(id) })), pages: await myPages(user.pageIds) };
    }),
  );
  app.post(
    "/api/ai-connections/approve",
    route(async (req) => {
      const user = requireOwner(req);
      const b = parse(z.object({ request: Request_, pageIds: PageIds.min(1, "Choose at least one Page."), scopes: Scopes, approveIn: ApproveIn, noDailyCap: z.boolean().default(false) }), req.body);
      const client = await checkRequest(b.request);
      return { redirectTo: await approveRequest(user, client, b.request, b) };
    }),
  );
  app.post(
    "/api/ai-connections/deny",
    route(async (req) => {
      requireOwner(req);
      const { request } = parse(z.object({ request: Request_ }), req.body);
      await checkRequest(request);
      return { redirectTo: returnTo(request, { error: "access_denied", error_description: "The person said no." }) };
    }),
  );

  // ---- Settings ----
  app.get(
    "/api/ai-connections",
    route(async (req) => {
      const user = requireOwner(req);
      const [connections, pages, waiting] = await Promise.all([listConnections(), myPages(user.pageIds), listActions({ waiting: true })]);
      return {
        endpoint: mcpUrl(),
        connections: connections.map(({ workspaceId: _w, userId, ...c }) => ({ ...c, mine: userId === user.id })),
        pages,
        waiting: await Promise.all(waiting.map(async (a) => (a.tool === "send_message" ? { ...a, chat: await waitingChat(a) } : a))),
        scopes: offered().map((id) => ({ id, ...SCOPE_WORDS[id] })),
        tools: TOOL_NAMES.map((name) => ({ name, ...TOOLS[name] })),
      };
    }),
  );
  app.patch(
    "/api/ai-connections/:id",
    route(async (req) => {
      const user = requireOwner(req);
      const c = await connectionOf(req);
      const patch = parse(z.object({ pageIds: PageIds, scopes: Scopes, toolsOff: z.array(z.enum(TOOL_NAMES as [ToolName, ...ToolName[]])).max(TOOL_NAMES.length), approveIn: ApproveIn, repliesIn: z.enum(["app", "card"]), deletesIn: z.enum(["app", "card"]), noDailyCap: z.boolean() }).partial().strict(), req.body);
      const { workspaceId: _w, userId: _u, ...next } = await updateConnection(user, c, patch);
      await dropReplies(c.id);
      return next;
    }),
  );
  app.delete(
    "/api/ai-connections/:id",
    route(async (req) => {
      requireOwner(req);
      await revokeConnection(await connectionOf(req));
      return { ok: true };
    }),
  );
  /** Tries every Page of a connection against Facebook, reading only. */
  app.post(
    "/api/ai-connections/:id/test",
    route(async (req) => {
      const user = requireOwner(req);
      const c = await connectionOf(req);
      await throttle(`ai-test:${user.id}`, 10, 5);
      const pages = (await listPages()).filter((p) => c.pageIds.includes(p.id));
      return {
        pages: await Promise.all(
          pages.map(async (p) => {
            try {
              const token = await tokenStatus(p);
              return { id: p.id, name: p.name, token, permissions: token.status === "working" ? await permissions(p.id, c.scopes) : null };
            } catch (e) {
              return { id: p.id, name: p.name, token: { status: "unreachable", detail: messageOf(e) }, permissions: null };
            }
          }),
        ),
      };
    }),
  );

  // ---- Waiting and done ----
  app.get(
    "/api/ai-actions",
    route(async (req) => {
      requireOwner(req);
      // Not strict: Vercel's rewrite adds its own `path` to every query.
      const { before } = parse(z.object({ before: z.iso.datetime({ offset: true }).optional() }), req.query);
      const actions = await listActions({ before, limit: 50 });
      return { actions, next: actions.length === 50 ? actions.at(-1)!.createdAt : null };
    }),
  );
  /** One request, waiting or settled: where the link in an AI app's chat leads. */
  app.get(
    "/api/ai-actions/:id",
    route(async (req) => {
      requireOwner(req);
      const a = await actionOf(req);
      const more = (await listActions({ id: a.id, limit: 1 }))[0];
      return a.tool === "send_message" && a.status === "waiting" ? { ...more, chat: await waitingChat(a) } : more;
    }),
  );
  /** A file of a request that waits, so the person sees what they approve. */
  app.get(
    "/api/ai-actions/:id/media/:n",
    route(async (req, reply) => {
      const user = requireOwner(req);
      const a = await actionOf(req);
      const { n } = parse(z.object({ n: z.coerce.number().int().min(0).max(9) }), req.params);
      const mediaId = a.input.media?.[n];
      if (!mediaId) throw new HttpError(404, "File not found.");
      const [m] = await mediaOf(user.workspaceId, [mediaId]);
      if (!m!.mime.startsWith("image/")) throw new HttpError(415, "Only pictures can be shown here.");
      const bytes = await mediaBytes(m!); // before the type is set, so a storage problem is still answered in words
      return reply.type(m!.mime).header("cache-control", "private, max-age=3600").send(bytes);
    }),
  );
  app.post(
    "/api/ai-actions/:id/approve",
    route(async (req) => {
      const user = requireOwner(req);
      const a = await actionOf(req);
      if (a.status !== "waiting") throw new HttpError(409, "This request was already settled.");
      if (!a.pageId || !user.pageIds.includes(a.pageId)) throw new HttpError(404, "Request not found.");
      // For a message: the newest one on the person's screen, so a reply never goes out past something unread.
      const { seen } = parse(z.object({ seen: z.string().max(80).optional() }), req.body ?? {});
      if (a.tool === "send_message") await checkSeen(a, seen);
      return approve(a.id, user);
    }),
  );
  /** "Edit in Inbox": the reply becomes the chat's draft and no longer waits here. */
  app.post(
    "/api/ai-actions/:id/edit",
    route(async (req) => {
      const user = requireOwner(req);
      const a = await actionOf(req);
      if (a.status !== "waiting") throw new HttpError(409, "This request was already settled.");
      if (a.tool !== "send_message" || !a.pageId || !user.pageIds.includes(a.pageId)) throw new HttpError(404, "Request not found.");
      return moveToInbox(a, user);
    }),
  );
  app.post(
    "/api/ai-actions/:id/decline",
    route(async (req) => {
      const user = requireOwner(req);
      const a = await actionOf(req);
      if (!(await decline(a.id, user.id))) throw new HttpError(409, "This request was already settled.");
      return { ok: true };
    }),
  );

  // ---- Several videos asked for at once (Figma 109 D) ----
  const groupOf = async (req: FastifyRequest, user: User) => {
    const found = await getGroup(parse(Id, req.params).id);
    if (!found || found.rows.some((r) => !r.pageId || !user.pageIds.includes(r.pageId))) throw new HttpError(404, "List not found.");
    return found;
  };
  /** The list as Page Manager draws it. A thumbnail is fetched by its row, never by where it is stored. */
  const listOf = async (req: FastifyRequest, user: User) => {
    const { group, rows } = await groupOf(req, user);
    const v = viewOf(group, rows);
    return { ...v, rows: v.rows.map(({ thumb, ...r }) => ({ ...r, thumb: !!thumb })) };
  };
  app.get("/api/ai-groups/:id", route(async (req) => listOf(req, requireOwner(req))));
  app.get(
    "/api/ai-groups/:id/thumbnail/:row",
    route(async (req, reply) => {
      const { group, rows } = await groupOf(req, requireOwner(req));
      const { row } = parse(z.object({ id: z.uuid(), row: z.uuid() }), req.params);
      const path = viewOf(group, rows).rows.find((r) => r.id === row)?.thumb;
      const r = path ? await openBlob(path) : null;
      if (!r) throw new HttpError(404, "File not found.");
      const type = servableType("thumbnail", r.headers.get("content-type"));
      if (!type) {
        await r.stream.cancel().catch(() => undefined);
        throw new HttpError(404, "File not found.");
      }
      // If this address is opened as a page, nothing in it may run or load.
      reply.header("content-security-policy", "default-src 'none'; sandbox").header("cache-control", "private, max-age=3600").type(type);
      return reply.send(Readable.fromWeb(r.stream as import("node:stream/web").ReadableStream));
    }),
  );
  app.post(
    "/api/ai-groups/:id/approve",
    route(async (req) => {
      const user = requireOwner(req);
      const { group } = await groupOf(req, user);
      const { leaveOut } = parse(z.object({ leaveOut: z.array(z.uuid()).max(50).default([]) }), req.body ?? {});
      if (!(await approveGroup(group.id, user, leaveOut, "Page Manager"))) throw new HttpError(409, "This list is already going out, or a newer one took its place.");
      return listOf(req, user);
    }),
  );
  app.post(
    "/api/ai-groups/:id/decline",
    route(async (req) => {
      const user = requireOwner(req);
      const { group } = await groupOf(req, user);
      if (!(await declineGroup(group.id, user, "Page Manager"))) throw new HttpError(409, "Nothing in this list waits any more.");
      return listOf(req, user);
    }),
  );
  app.post(
    "/api/ai-groups/:id/stop",
    route(async (req) => {
      const user = requireOwner(req);
      const { group } = await groupOf(req, user);
      await stopGroup(group.id);
      return listOf(req, user);
    }),
  );
  app.post(
    "/api/ai-groups/:id/retry",
    route(async (req) => {
      const user = requireOwner(req);
      const { group } = await groupOf(req, user);
      const c = await getConnection(group.connectionId);
      if (!c || !(await retryGroup(group.id, c, user))) throw new HttpError(409, "Nothing here can be tried again.");
      return listOf(req, user);
    }),
  );
}
