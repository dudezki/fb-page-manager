import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { inboxApi, type PageCounts, type ThreadKind } from "../lib/inboxApi";
import { useAppStore } from "./app";
import { idle, isAway, onBack } from "../lib/attention";

/**
 * Comments and messages waiting on every Page the person may use, kept current by one WebSocket per tab. Whenever that
 * isn't open (dropped, or switched off on the server) the same numbers are asked for every 15 seconds. Numbers only:
 * the Inbox reads its own list when a Page's `rev` moves.
 */

const POLL_MS = 15_000;
const HIDDEN_MS = 5 * 60_000;
/** The server says "ok" every 25 s; silence this long means the connection is dead even if the browser hasn't noticed. */
const SILENT_MS = 65_000;
const STALE_MS = 60_000;
/** Close codes from server/src/live/socket.ts. */
const RENEW = 4000;

const NONE: PageCounts = { message: 0, comment: 0, youtube: 0, instagram: 0, rev: 0 };

/** 1, 2, 4… up to 30 seconds, spread out so many tabs don't return at the same moment. */
export const retryDelay = (tries: number, random = Math.random()) => Math.min(30_000, 1000 * 2 ** tries) * (0.5 + random / 2);

export const useLiveStore = defineStore("live", () => {
  const app = useAppStore();
  const counts = ref<Record<string, PageCounts>>({});
  /** The half of the Inbox on screen, so its icon can say so. Set by the Inbox. */
  const openKind = ref<ThreadKind | null>(null);
  /** Goes up when the server says this person's Pages or role changed. */
  const accessTick = ref(0);
  const lastOk = ref(0);
  const stale = ref(false);
  /** "8:41" once nothing has answered for a minute; null while the numbers are current. */
  const staleSince = computed(() =>
    stale.value && lastOk.value ? new Date(lastOk.value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?[ap]m$/i, "") : null,
  );

  /** `comment` here is everything to answer: Facebook's comments, the channel's and the Instagram account's. */
  const of = (pageId: string | null | undefined): PageCounts => {
    const c = (pageId && counts.value[pageId]) || NONE;
    const more = c.youtube + (c.instagram ?? 0); // a server from before Instagram comments doesn't say
    return more ? { ...c, comment: c.comment + more } : c;
  };
  const total = (pageId: string | null | undefined) => of(pageId).comment + of(pageId).message;

  let running = false;
  /** Changes on every start and stop, so an answer for the previous person is dropped. */
  let session = 0;
  let allowed = false;
  let ws: WebSocket | null = null;
  let tries = 0;
  let heardAt = 0;
  let retryTimer: number | undefined;
  let pollTimer: number | undefined;
  let hiddenTimer: number | undefined;
  let stopOnBack: (() => void) | undefined;

  function heard() {
    heardAt = lastOk.value = Date.now();
    stale.value = false;
  }

  /** Takes in new numbers, never letting an older answer replace a newer one. `full`: Pages left out are gone. */
  function apply(pages: Record<string, PageCounts>, full: boolean) {
    const next = full ? {} : { ...counts.value };
    for (const [id, c] of Object.entries(pages)) {
      const have = counts.value[id];
      next[id] = have && have.rev > c.rev ? have : c;
    }
    counts.value = next;
  }

  async function refresh() {
    if (!running) return;
    const mine = session;
    try {
      const r = await inboxApi.counts(app.selectedPage?.id);
      if (mine !== session) return;
      apply(r.pages, true);
      heard();
      allowed = r.live;
      if (allowed && !ws && !retryTimer) connect();
    } catch {
      if (mine === session && lastOk.value && Date.now() - lastOk.value > STALE_MS) stale.value = true;
    }
  }

  function drop() {
    const old = ws;
    ws = null;
    old?.close();
    window.clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  function sayWatching() {
    const id = app.selectedPage?.id;
    if (id && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "watch", pageId: id }));
  }

  function connect() {
    if (!running || !allowed || ws || isAway()) return;
    const s = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live`);
    ws = s;
    heardAt = Date.now();
    s.onopen = () => ws === s && sayWatching();
    s.onmessage = (e) => {
      if (ws !== s) return;
      let m: { type?: string; full?: boolean; pages?: Record<string, PageCounts> };
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      heard();
      tries = 0;
      if (m.type === "counts" && m.pages) apply(m.pages, !!m.full);
      else if (m.type === "access") accessTick.value++;
    };
    s.onclose = (e) => {
      if (ws !== s) return; // we closed it ourselves
      ws = null;
      if (!running || isAway()) return;
      // Renewing is routine; anything else gets a fresh look now, which also notices an ended sign-in.
      if (e.code !== RENEW) void refresh();
      retryTimer = window.setTimeout(
        () => {
          retryTimer = undefined;
          connect();
        },
        e.code === RENEW ? Math.random() * 1000 : retryDelay(tries++),
      );
    };
  }

  function tick() {
    if (isAway()) return;
    if (ws && Date.now() - heardAt > SILENT_MS) drop();
    if (ws?.readyState !== WebSocket.OPEN) void refresh();
  }

  function onVisibility() {
    window.clearTimeout(hiddenTimer);
    if (document.hidden) hiddenTimer = window.setTimeout(drop, HIDDEN_MS);
  }
  // Untouched for 15 minutes: the connection closes at once, so the database can sleep.
  watch(idle, (on) => on && running && drop());
  function onOnline() {
    drop();
    tries = 0;
    void refresh();
  }

  function start() {
    if (running) return;
    running = true;
    session++;
    void refresh();
    pollTimer = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", onVisibility);
    stopOnBack = onBack(tick);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", drop);
  }

  /** On sign-out: the connection closes and nothing of this person's stays. */
  function stop() {
    running = false;
    session++;
    allowed = false;
    tries = 0;
    drop();
    window.clearInterval(pollTimer);
    window.clearTimeout(hiddenTimer);
    document.removeEventListener("visibilitychange", onVisibility);
    stopOnBack?.();
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", drop);
    counts.value = {};
    lastOk.value = 0;
    stale.value = false;
  }

  watch(() => app.selectedPage?.id, sayWatching);

  return { counts, openKind, accessTick, staleSince, of, total, refresh, start, stop };
});
