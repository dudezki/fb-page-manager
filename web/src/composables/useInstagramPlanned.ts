import { onBeforeUnmount, ref, watch } from "vue";
import { onBack } from "../lib/attention";
import { instagramApi, type PlannedPost } from "../lib/instagramApi";

/**
 * A Page's videos that wait for their time on Instagram (Figma 103 B). `pageId` is null where Instagram isn't offered.
 * `tick` changes with each reload of the app's data: once a time has come, the list is asked for again until it is gone.
 */
export function useInstagramPlanned(pageId: () => string | null, tick: () => unknown) {
  const posts = ref<PlannedPost[]>([]);
  const loaded = ref(false);
  const error = ref<string | null>(null);
  async function load() {
    const id = pageId();
    if (!id) return void (loaded.value = true);
    try {
      const r = await instagramApi.scheduled(id);
      if (pageId() !== id) return;
      if (JSON.stringify(r.posts) !== JSON.stringify(posts.value)) posts.value = r.posts;
      error.value = null;
    } catch (e) {
      // What is on screen still stands; only a list that never came is worth saying.
      if (pageId() === id && !loaded.value) error.value = e instanceof Error ? e.message : String(e);
    }
    if (pageId() === id) loaded.value = true;
  }
  watch(pageId, () => ((posts.value = []), (loaded.value = false), (error.value = null), void load()), { immediate: true });
  watch(tick, () => posts.value.some((p) => Date.parse(p.publishAt) <= Date.now()) && void load());
  onBeforeUnmount(onBack(() => void load()));
  return { posts, loaded, error, load };
}
