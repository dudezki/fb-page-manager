import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { canUsePage, sessionUser } from "../auth.js";
import { config } from "../config.js";
import { countsByPage, inboxRevs } from "../inbox/store.js";
import { safetySync } from "../inbox/sync.js";
import { sameOrigin } from "../sameOrigin.js";
import { accessChanged, announce, changedIds, parseWatch, samePages, sendFull, type Client } from "./hub.js";

/**
 * The live connection at /api/live: one per open tab, carrying the counts of every Page the person may use. Webhooks land on other server instances, so Postgres is what they share: each
 * instance asks it once every few seconds for all its connections, and not at all when it has none.
 */

const TIMING = {
  /** How often the database is asked what changed. */
  checkMs: 3_000,
  /** How often sign-in and Page access are checked again, and quiet connections pinged. */
  recheckMs: 25_000,
  /** Vercel ends the function at 300 s (vercel.json); leaving a little earlier lets the browser reconnect calmly. */
  maxAgeMs: 280_000,
};
const MAX_PER_USER = 10;

/** Close codes the browser knows (web/src/stores/live.ts): reconnect now, or stop because the sign-in ended. */
export const CLOSE = { renew: 4000, signedOut: 4001 } as const;

interface Live extends Client {
  ws: WebSocket;
  headers: { cookie?: string };
  since: number;
  alive: boolean;
}

function refuse(socket: Duplex, status: string) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

const logError = (what: string) => (e: unknown) => console.error(`[live] ${what}:`, e instanceof Error ? e.message : e);

export function attachLive(server: Server, timing: Partial<typeof TIMING> = {}) {
  const t = { ...TIMING, ...timing };
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const clients = new Set<Live>();
  let revs = new Map<string, number>();
  let checking = false;
  let rechecking = false;
  let checkTimer: NodeJS.Timeout | undefined;
  let recheckTimer: NodeJS.Timeout | undefined;

  const ofUser = (id: string) => [...clients].filter((c) => c.user.id === id).length;

  async function check() {
    if (checking || !clients.size) return;
    checking = true;
    try {
      const now = await inboxRevs();
      const ids = changedIds(revs, now);
      // A new Page: its owner's list doesn't have it yet, and shouldn't wait for the next recheck.
      if (revs.size && ids.some((id) => !revs.has(id))) for (const c of [...clients].filter((x) => x.user.role === "owner")) await refreshAccess(c);
      const removed = !samePages(revs, now) && [...revs.keys()].some((id) => !now.has(id));
      if (removed) {
        // A Page was taken out of the app: everyone gets the whole picture again.
        const all = await countsByPage(null);
        for (const c of clients) sendFull(c, all);
      } else if (ids.length) announce(clients, await countsByPage(ids));
      revs = now; // only after the news went out, so a failed read is tried again
    } catch (e) {
      logError("check")(e);
    } finally {
      checking = false;
    }
  }

  /** Reads the sign-in and its Pages again, and says so when they changed. */
  async function refreshAccess(c: Live) {
    const user = await sessionUser(c).catch(() => undefined); // undefined: the database didn't answer, try next time
    if (user === undefined) return;
    if (!user) return c.ws.close(CLOSE.signedOut, "signed out");
    const changed = accessChanged(c.user, user);
    c.user = user;
    if (!changed) return;
    if (c.watch && !canUsePage(user, c.watch)) c.watch = null;
    c.send({ v: 1, type: "access" });
    sendFull(c, await countsByPage(user.pageIds));
  }

  async function recheck() {
    if (rechecking) return;
    rechecking = true;
    try {
      for (const c of [...clients]) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        c.ws.ping();
        c.send({ v: 1, type: "ok" });
        if (Date.now() - c.since > t.maxAgeMs - t.recheckMs) {
          c.ws.close(CLOSE.renew, "renew");
          continue;
        }
        await refreshAccess(c);
      }
      const pages = [...revs.keys()].filter((id) => [...clients].some((c) => canUsePage(c.user, id)));
      const watched = [...new Set([...clients].flatMap((c) => (c.watch ? [c.watch] : [])))];
      await safetySync(pages, watched);
    } catch (e) {
      logError("recheck")(e);
    } finally {
      rechecking = false;
    }
  }

  function start() {
    checkTimer ??= setInterval(() => void check(), t.checkMs);
    recheckTimer ??= setInterval(() => void recheck(), t.recheckMs);
  }
  function stop() {
    clearInterval(checkTimer);
    clearInterval(recheckTimer);
    checkTimer = recheckTimer = undefined;
    revs = new Map(); // the next connection starts from a fresh look
  }

  async function join(ws: WebSocket, req: IncomingMessage, user: Client["user"]) {
    const c: Live = {
      ws,
      user,
      headers: { cookie: req.headers.cookie },
      watch: null,
      since: Date.now(),
      alive: true,
      send: (m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m)),
    };
    ws.on("error", logError("connection"));
    ws.on("pong", () => (c.alive = true));
    ws.on("message", (data) => {
      const pageId = parseWatch(data.toString());
      if (pageId !== null) c.watch = canUsePage(c.user, pageId) ? pageId : null;
    });
    ws.on("close", () => {
      clients.delete(c);
      if (!clients.size) stop();
    });
    clients.add(c);
    start();
    try {
      sendFull(c, await countsByPage(user.pageIds));
    } catch (e) {
      logError("first counts")(e);
      ws.close(1011, "try again");
    }
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    if ((req.url ?? "").split("?")[0] !== "/api/live") return refuse(socket, "404 Not Found");
    if (!config.liveSocket) return refuse(socket, "503 Service Unavailable");
    // A WebSocket starts as a GET, which the API's own cross-site check lets through, so it is checked here.
    const forwarded = config.trustProxy ? String(req.headers["x-forwarded-host"] ?? "").split(",")[0]!.trim() : "";
    const origin = req.headers.origin;
    if (!origin || !sameOrigin(origin, forwarded || req.headers.host)) return refuse(socket, "403 Forbidden");
    const user = await sessionUser(req);
    if (!user) return refuse(socket, "401 Unauthorized");
    if (ofUser(user.id) >= MAX_PER_USER) return refuse(socket, "429 Too Many Requests");
    wss.handleUpgrade(req, socket, head, (ws) => void join(ws, req, user));
  }

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", logError("upgrade"));
    void upgrade(req, socket, head).catch((e) => {
      logError("upgrade")(e);
      refuse(socket, "500 Internal Server Error");
    });
  });
  return { clients };
}
