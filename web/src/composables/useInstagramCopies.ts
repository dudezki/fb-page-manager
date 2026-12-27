import { onBeforeUnmount, ref, watch } from "vue";
import { isAway } from "../lib/attention";
import { instagramApi, unfit, type InstagramCopy } from "../lib/instagramApi";

const MOVING = new Set<InstagramCopy["status"]>(["waiting", "uploading", "processing"]);

/** Which of a Page's videos went to Instagram, or are on their way, for the Published list. `pageId` is null where Instagram isn't offered. */
export function useInstagramCopies(pageId: () => string | null) {
  const copies = ref<Record<string, { status: InstagramCopy["status"] }>>({});
  const canSend = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function load() {
    clearTimeout(timer);
    const id = pageId();
    if (!id) return;
    if (!isAway()) {
      try {
        const r = await instagramApi.copies(id);
        if (pageId() !== id) return;
        copies.value = r.copies;
        canSend.value = r.canSend;
      } catch {
        // The list does its job without them.
      }
    }
    clearTimeout(timer);
    if (Object.values(copies.value).some((c) => MOVING.has(c.status))) timer = setTimeout(load, 30_000);
  }
  watch(pageId, () => ((copies.value = {}), (canSend.value = false), void load()), { immediate: true });
  onBeforeUnmount(() => clearTimeout(timer));
  /** What the video's menu says, or null when there is nothing to do. One Instagram can't take isn't offered. */
  function label(v: { id: string; lengthSec: number | null }): string | null {
    if (copies.value[v.id]) return "See Instagram post";
    return canSend.value && !unfit({ durationSec: v.lengthSec, videoBytes: null }) ? "Post to Instagram" : null;
  }
  const failed = (v: { id: string }) => ["failed", "refused"].includes(copies.value[v.id]?.status ?? "");
  return { load, label, failed };
}
