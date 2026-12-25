import { computed, ref, watch } from "vue";
import { bytesOf, DESCRIPTION_MAX_BYTES, forYouTube, TITLE_MAX, youtubeApi, type Twin, type YouTubeAsk, type YouTubeChoices } from "../lib/youtubeApi";

/**
 * "Also post to YouTube" for the movie being prepared. The title and description follow the movie's own until the
 * person changes them. Starts switched on only with automatic sync, which they agreed to in Settings.
 */
export function useYouTubeCopy(pageId: () => string | null, movie: () => { title: string; text: string }) {
  const twin = ref<Twin | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const on = ref(false);
  const choices = ref<YouTubeChoices>({ visibility: "private", madeForKids: null, syntheticMedia: null });
  const edited = ref<{ title: string | null; description: string | null }>({ title: null, description: null });

  async function load() {
    const id = pageId();
    twin.value = null;
    error.value = null;
    on.value = false;
    loading.value = !!id;
    if (!id) return;
    try {
      const s = await youtubeApi.get(id);
      if (pageId() !== id) return;
      twin.value = s.on ? s.channel : null;
      if (twin.value) {
        const { visibility, madeForKids, syntheticMedia, autoSync, needsReconnect } = twin.value;
        choices.value = { visibility, madeForKids, syntheticMedia };
        on.value = autoSync && !needsReconnect;
      }
    } catch (e) {
      if (pageId() === id) error.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (pageId() === id) loading.value = false;
    }
  }
  watch(pageId, load, { immediate: true });

  const own = computed(() => forYouTube(movie().title, movie().text));
  const title = computed({ get: () => edited.value.title ?? own.value.title, set: (v) => (edited.value.title = v) });
  const description = computed({ get: () => edited.value.description ?? own.value.description, set: (v) => (edited.value.description = v) });
  /** What is still missing. The server checks the same. */
  const problem = computed(() => {
    if (loading.value) return "Checking this Page's YouTube channel…";
    if (!on.value) return null;
    if (!title.value.trim()) return "Give the YouTube video a title.";
    if ([...title.value.trim()].length > TITLE_MAX) return `The YouTube title is over ${TITLE_MAX} characters.`;
    if (bytesOf(description.value.trim()) > DESCRIPTION_MAX_BYTES) return "The YouTube description is too long.";
    if (/[<>]/.test(title.value + description.value)) return "YouTube doesn't take < or > in the title or description.";
    if (choices.value.madeForKids === null || choices.value.syntheticMedia === null) return "Answer both YouTube questions.";
    return null;
  });
  /** What to send with the post: never undefined, so what the screen shows is what happens. */
  const ask = computed<YouTubeAsk | null>(() =>
    on.value && twin.value && !problem.value
      ? { channelId: twin.value.id, title: title.value.trim(), description: description.value.trim(), visibility: choices.value.visibility, madeForKids: choices.value.madeForKids!, syntheticMedia: choices.value.syntheticMedia! }
      : null,
  );
  return { twin, loading, error, on, choices, title, description, problem, ask, load };
}
