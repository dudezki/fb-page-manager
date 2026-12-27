import { computed, ref, watch } from "vue";
import { youtubeApi, type Twin, type YouTubeAsk, type YouTubeChoices } from "../lib/youtubeApi";
import { useYouTubeWords } from "./useYouTubeWords";

/**
 * YouTube in "Post to" for the movie being prepared (Figma 107). It goes up with the movie's own title, caption and
 * hashtags unless the person gives YouTube its own; AI writes the tags once it is switched on (useYouTubeWords.ts). Starts switched on only with automatic sync, which they turned on in Settings; nothing goes up until they confirm the post. What the person
 * chose belongs to that movie alone: it never carries over to the next one, and comes back when Facebook refuses the post.
 */
export function useYouTubeCopy(pageId: () => string | null, movie: () => { id: string; failed: boolean; title: string; text: string; /** The Page the movie is saved for. */ savedFor: string | null; readable: boolean; settled: boolean }) {
  const chosen = new Map<string, { channelId: string; on: boolean; choices: YouTubeChoices }>();
  const twin = ref<Twin | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const on = ref(false);
  const choices = ref<YouTubeChoices>({ visibility: "private", madeForKids: null, syntheticMedia: null });

  async function load() {
    const id = pageId();
    const { id: movieId, failed } = movie();
    const current = () => pageId() === id && movie().id === movieId;
    twin.value = null;
    error.value = null;
    on.value = false;
    loading.value = !!id;
    if (!id) return;
    try {
      // Trying a refused post again: the last answer counts, not automatic sync.
      const [s, last] = await Promise.all([youtubeApi.get(id), failed ? youtubeApi.copy(movieId) : null]);
      if (!current()) return;
      twin.value = s.on ? s.channel : null;
      if (twin.value) {
        const { visibility, madeForKids, syntheticMedia, autoSync, needsReconnect } = twin.value;
        const mine = chosen.get(movieId);
        const same = mine?.channelId === twin.value.id ? mine : null;
        choices.value = same?.choices ?? { visibility, madeForKids, syntheticMedia };
        on.value = !needsReconnect && (same?.on ?? (last ? !!last.copy : autoSync));
      }
    } catch (e) {
      if (current()) error.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (current()) loading.value = false;
    }
  }
  watch([() => movie().id, pageId], load, { immediate: true });
  /** The person's own choice for this movie. */
  function choose(part: { on?: boolean; choices?: YouTubeChoices }) {
    if (part.on !== undefined) on.value = part.on;
    if (part.choices) choices.value = part.choices;
    if (twin.value) chosen.set(movie().id, { channelId: twin.value.id, on: on.value, choices: choices.value });
  }

  const words = useYouTubeWords(
    () => (on.value && twin.value && movie().savedFor === pageId() ? { pageId: pageId()!, movie: movie().id } : null),
    movie,
    { shared: true },
  );
  const problem = computed(() => {
    if (loading.value) return "Checking this Page's YouTube channel…";
    if (!on.value) return null;
    return words.problem(choices.value);
  });
  /** What to send with the post: never undefined, so what the screen shows is what happens. */
  const ask = computed<YouTubeAsk | null>(() =>
    on.value && twin.value && !problem.value
      ? { channelId: twin.value.id, title: words.title.value.trim(), description: words.fullDescription.value, tags: words.tags.value, visibility: choices.value.visibility, madeForKids: choices.value.madeForKids!, syntheticMedia: choices.value.syntheticMedia! }
      : null,
  );
  return { twin, error, on, choices, words, problem, ask, load, choose };
}
