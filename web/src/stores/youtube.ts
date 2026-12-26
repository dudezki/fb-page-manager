import { defineStore } from "pinia";
import { computed, shallowRef } from "vue";
import { isAway, onBack } from "../lib/attention";
import { youtubeApi, type YouTubeUpload } from "../lib/youtubeApi";
import { useAppStore } from "./app";

/**
 * Videos on their way to YouTube, on any of the Pages. The server sends them, so this only asks how they stand: often
 * while something moves, not at all otherwise. Whoever starts, retries or stops one calls `check`.
 */
const DONE_LINGER_MS = 6000;
export const isMoving = (u: YouTubeUpload) => ["waiting", "queued", "uploading", "processing"].includes(u.status);

export const useYouTubeStore = defineStore("youtube", () => {
  /** Moving ones, and those that ended while this tab was watching, until dismissed. */
  const uploads = shallowRef<YouTubeUpload[]>([]);
  const seen = new Set<string>();
  const dismissed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run = 0;

  const moving = computed(() => uploads.value.filter(isMoving));
  const pctOf = (u: YouTubeUpload) => (u.status === "processing" || u.status === "done" ? 100 : (u.progress ?? 0) * 100);
  /** Weighted by size, like the ring for uploads from this browser. */
  const overallPct = computed(() => {
    const total = moving.value.reduce((s, u) => s + Math.max(u.bytes, 1), 0);
    return total ? moving.value.reduce((s, u) => s + Math.max(u.bytes, 1) * pctOf(u), 0) / total : 100;
  });

  async function check() {
    clearTimeout(timer);
    if (!useAppStore().isOwner) return;
    const mine = ++run;
    try {
      const list = (await youtubeApi.uploads()).uploads;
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
