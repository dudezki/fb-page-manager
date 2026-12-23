import { AsyncLocalStorage } from "node:async_hooks";

interface Context {
  userId: string | null;
  /** Read it with currentWorkspace() in workspace.ts, which refuses when there is none. */
  workspaceId?: string | null;
  planId?: string | null;
}

/** Who the current work is for, in which workspace, and the week plan it works on, so code deep inside can tell. */
export const requestContext = new AsyncLocalStorage<Context>();
export const currentUserId = () => requestContext.getStore()?.userId ?? null;
export const currentPlanId = () => requestContext.getStore()?.planId ?? null;
/** Runs `fn` with its AI costs counted towards this week plan. */
export const forPlan = <T>(planId: string | null, fn: () => Promise<T>) => requestContext.run({ userId: null, ...requestContext.getStore(), planId }, fn);
/** Runs `fn` for this person, in the workspace already open. */
export const forUser = <T>(userId: string | null, fn: () => Promise<T>) => requestContext.run({ ...requestContext.getStore(), userId }, fn);
