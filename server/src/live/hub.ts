import type { User } from "../auth.js";
import { canUsePage } from "../auth.js";
import type { PageCounts } from "../inbox/store.js";

/**
 * Who hears what over the live connection, with no socket, database or clock of its own so the access rules can be
 * tested. Messages carry Page ids and numbers only: never names or text.
 */

export type LiveMessage =
  | { v: 1; type: "counts"; full: boolean; pages: Record<string, PageCounts> }
  /** Your Pages or role changed: read them again. */
  | { v: 1; type: "access" }
  /** Still here. A browser cannot see pings, so this is how it notices a dead connection. */
  | { v: 1; type: "ok" };

export interface Client {
  user: User;
  /** The Page on this tab's screen, once it says so: synced with Facebook more often than the others. */
  watch: string | null;
  send: (m: LiveMessage) => void;
}

/** Only the Pages this person may use. */
export const visiblePages = (user: User, pages: Record<string, PageCounts>) =>
  Object.fromEntries(
    Object.entries(pages)
      .filter(([id]) => canUsePage(user, id))
      // YouTube is the super admin's (role table in DEPLOY.md): nobody else is told how many of its comments wait.
      .map(([id, c]) => [id, user.role === "owner" ? c : { ...c, youtube: 0 }]),
  );

/** The whole picture, sent on every connect so nothing missed can stay wrong. */
export function sendFull(c: Client, pages: Record<string, PageCounts>) {
  c.send({ v: 1, type: "counts", full: true, pages: visiblePages(c.user, pages) });
}

/** New counts for the Pages that changed. An open Inbox reloads its list when its Page's rev moves. */
export function announce(clients: Iterable<Client>, changed: Record<string, PageCounts>) {
  for (const c of clients) {
    const pages = visiblePages(c.user, changed);
    if (Object.keys(pages).length) c.send({ v: 1, type: "counts", full: false, pages });
  }
}

/** The Pages whose number moved, or that are new. */
export const changedIds = (before: Map<string, number>, now: Map<string, number>) => [...now].filter(([id, rev]) => before.get(id) !== rev).map(([id]) => id);

export const samePages = (a: { keys(): Iterable<string> }, b: Map<string, number>) => {
  const ids = [...a.keys()];
  return ids.length === b.size && ids.every((id) => b.has(id));
};

/** True when a re-read account may use different Pages than before. */
export const accessChanged = (a: User, b: User) => a.role !== b.role || [...a.pageIds].sort().join() !== [...b.pageIds].sort().join();

/** The one thing a browser may say: which Page it is looking at. Anything else is ignored. */
export function parseWatch(raw: string): string | null {
  try {
    const m: unknown = JSON.parse(raw);
    if (!m || typeof m !== "object") return null;
    const { type, pageId } = m as Record<string, unknown>;
    return type === "watch" && typeof pageId === "string" && pageId.length <= 64 ? pageId : null;
  } catch {
    return null;
  }
}
