import { AsyncLocalStorage } from "node:async_hooks";

/** Who the current request is for, so an AI call deep in the code can be put against the person who asked. */
export const requestContext = new AsyncLocalStorage<{ userId: string | null }>();
export const currentUserId = () => requestContext.getStore()?.userId ?? null;
