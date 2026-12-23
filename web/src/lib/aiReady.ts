import { computed, toValue, type MaybeRefOrGetter } from "vue";
import { useAppStore } from "../stores/app";

export type AiWork = "text" | "pictures";

/**
 * Whether a Page's AI has a key for this kind of work: the Page given, else the selected one, else the workspace's default AI.
 * True until that is known, so nothing flashes while loading. It only decides what to show; the server refuses without a key.
 */
export function useAiReady(work: MaybeRefOrGetter<AiWork>, pageId?: MaybeRefOrGetter<string | null | undefined>) {
  const store = useAppStore();
  return computed(() => {
    const id = toValue(pageId);
    const page = id ? store.pages.find((p) => p.id === id) : store.selectedPage;
    if (page) return page.ai[toValue(work)];
    if (!store.me) return true;
    return store.me.app.aiReady.includes(toValue(work) === "pictures" ? "gateway" : store.me.app.aiProvider);
  });
}
