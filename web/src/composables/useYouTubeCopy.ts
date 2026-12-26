import { computed, ref, watch } from "vue";
import { bytesOf, DESCRIPTION_MAX_BYTES, forYouTube, TITLE_MAX, youtubeApi, type Twin, type YouTubeAsk, type YouTubeChoices } from "../lib/youtubeApi";

/**
 * "Also post to YouTube" for the movie being prepared. The title and description follow the movie's own until the
 * person changes them. Starts switched on only with automatic sync, which they turned on in Settings; nothing goes up until they confirm the post. What the person
 * chose belongs to that movie alone: it never carries over to the next one, and comes back when Facebook refuses the post.
 */
export function useYouTubeCopy(pageId: () => string | null, movie: () => { id: string; failed: boolean; title: string; text: string }) {
  const chosen = new Map<string, { channelId: string; on: boolean; choices: YouTubeChoices }>();
  const edits = new Map<string, { title: string | null; description: string | null }>();
  const twin = ref<Twin | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const on = ref(false);
  const choices = ref<YouTubeChoices>({ visibility: "private", madeForKids: null, syntheticMedia: null });
  /** Null while it still follows the movie. */
  const edited = ref<{ title: string | null; description: string | null }>({ title: null, description: null });

  async function load() {
    const id = pageId();
    const { id: movieId, failed } = movie();
    const current = () => pageId() === id && movie().id === movieId;
    if (!edits.has(movieId)) edits.set(movieId, { title: null, description: null });
    edited.value = edits.get(movieId)!;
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
  return { twin, error, on, choices, title, description, problem, ask, load, choose };
}
