import { defineStore } from "pinia";
import { computed, shallowRef } from "vue";
import { isAway, onBack } from "../lib/attention";
import { useAppStore } from "./app";

/** A video the server is sending to YouTube or Instagram. */
export interface Sending {
  id: string;
  title: string;
  status: "waiting" | "queued" | "uploading" | "processing" | "done" | "failed" | "refused" | "cancelled";
  /** 0 to 1 while it uploads; null when it can't be measured. */
  progress: number | null;
  url: string | null;
  /** Why it ended, or why the last try failed while it waits for `retryAt`. */
  error: string | null;
  retryAt?: string | null;
  bytes: number;
  pageId: string | null;
  videoId: string | null;
  batchId: string | null;
}
/**
 * The recipe for the YouTube and the Instagram store: videos on their way there, on any of the Pages. The server sends them, so this only asks how they stand: often
 * while something moves, not at all otherwise. Whoever starts, retries or stops one calls `check`.
 */
const DONE_LINGER_MS = 6000;
export const isMoving = (u: Sending) => ["waiting", "queued", "uploading", "processing"].includes(u.status);

export const sendingStore = (name: string, ask: () => Promise<{ uploads: Sending[] }>) => defineStore(name, () => {
  /** Moving ones, and those that ended while this tab was watching, until dismissed. */
  const uploads = shallowRef<Sending[]>([]);
  const seen = new Set<string>();
  const dismissed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run = 0;

  const moving = computed(() => uploads.value.filter(isMoving));
  const pctOf = (u: Sending) => (u.status === "processing" || u.status === "done" ? 100 : (u.progress ?? 0) * 100);
  /** Weighted by size, like the ring for uploads from this browser. Without those that wait for another try. */
  const overallPct = computed(() => {
    const going = moving.value.filter((u) => !u.retryAt);
    const total = going.reduce((s, u) => s + Math.max(u.bytes, 1), 0);
    return total ? going.reduce((s, u) => s + Math.max(u.bytes, 1) * pctOf(u), 0) / total : 100;
  });

  async function check() {
    clearTimeout(timer);
    if (!useAppStore().isOwner) return;
    const mine = ++run;
    try {
      const list = (await ask()).uploads;
      if (mine !== run) return;
      for (const u of list) {
        if (isMoving(u)) {
          seen.add(u.id);
          dismissed.delete(u.id); // sent again
        } else if (u.status === "done" && seen.has(u.id) && !dismissed.has(u.id)) setTimeout(() => dismiss(u.id), DONE_LINGER_MS);
      }
      uploads.value = list.filter((u) => seen.has(u.id) && !dismissed.has(u.id));
    } catch {
      // It asks again; the video's own page tells what is wrong.
    }
    if (mine === run) plan();
  }
  function plan() {
    clearTimeout(timer);
    if (moving.value.length) timer = setTimeout(() => !isAway() && void check(), moving.value.some((u) => u.status === "uploading") ? 4_000 : 10_000);
  }
  function dismiss(id: string) {
    const u = uploads.value.find((x) => x.id === id);
    if (u && isMoving(u)) return;
    dismissed.add(id);
    uploads.value = uploads.value.filter((x) => x.id !== id);
  }
  function reset() {
    run++;
    clearTimeout(timer);
    uploads.value = [];
    seen.clear();
    dismissed.clear();
  }
  onBack(() => void check());
  return { uploads, moving, overallPct, pctOf, check, dismiss, reset };
});
