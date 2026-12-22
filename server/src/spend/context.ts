import { AsyncLocalStorage } from "node:async_hooks";

/** Who the current request is for, and the week plan it works on, so an AI call deep in the code can be put against both. */
export const requestContext = new AsyncLocalStorage<{ userId: string | null; planId?: string | null }>();
export const currentUserId = () => requestContext.getStore()?.userId ?? null;
export const currentPlanId = () => requestContext.getStore()?.planId ?? null;
/** Runs `fn` with its AI costs counted towards this week plan. */
export const forPlan = <T>(planId: string | null, fn: () => Promise<T>) => requestContext.run({ userId: currentUserId(), planId }, fn);
