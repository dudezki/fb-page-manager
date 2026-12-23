import type { FastifyReply, FastifyRequest } from "fastify";
import { one } from "./db.js";
import { FIRST_WORKSPACE } from "./migrations/workspaces.js";
import { requestContext } from "./spend/context.js";

/**
 * Which workspace the work at hand belongs to. A request gets it from the session, never from what the browser sent;
 * webhooks and scheduled jobs get it from the Page they handle. Everything that reads or writes workspace data asks here.
 */

/** Throws when none is set, so work that forgot to say whose it is stops instead of touching somebody's data. */
export function currentWorkspace(): string {
  const id = requestContext.getStore()?.workspaceId;
  if (!id) throw new Error("No workspace is open for this work.");
  return id;
}

export const inWorkspace = <T>(workspaceId: string, fn: () => Promise<T>): Promise<T> =>
  requestContext.run({ userId: null, ...requestContext.getStore(), workspaceId }, fn);

/** For webhooks and scheduled jobs: runs `fn` in the workspace that holds the Page. */
export async function inPageWorkspace<T>(pageId: string, fn: () => Promise<T>): Promise<T> {
  const r = await one<{ id: string }>("SELECT workspace_id AS id FROM pages WHERE id = $1", [pageId]);
  if (!r) throw new Error("This Page is not in the app.");
  return inWorkspace(r.id, fn);
}

/** Condition for rows that hang off a Page: only those of the workspace passed as `param`. */
export const pageInWorkspace = (param: string, column = "page_id") => `${column} IN (SELECT id FROM pages WHERE workspace_id = ${param})`;

/** The AI keys in the app's environment pay for the first workspace only. Others need a key of their own. */
export const mayUsePlatformKeys = () => currentWorkspace() === FIRST_WORKSPACE;

/** Opens the signed-in person's workspace for the rest of the request. A preValidation hook: reading a body would drop a context set earlier. */
export const openContext = (req: FastifyRequest, _reply: FastifyReply, done: () => void) =>
  requestContext.run({ userId: req.user?.id ?? null, workspaceId: req.user?.workspaceId ?? null }, done);
