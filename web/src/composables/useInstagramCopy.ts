import { computed, ref, watch } from "vue";
import { captionProblem, instagramApi, unfit, type InstagramAsk } from "../lib/instagramApi";
import { useInstagramWords } from "./useInstagramWords";

/**
 * Instagram in "Post to" for the movie being prepared (Figma 95 B, 101 D, 107). Starts on only with automatic sync, which
 * they turned on in Settings, with their answer about AI filled in; nothing goes up until they confirm the post. The
 * caption starts from the Facebook one and follows it until they change it or keep one AI wrote (Figma 102 B). What the person chose belongs to that movie
 * alone, and comes back when Facebook refuses the post.
 */
export function useInstagramCopy(
  /** The Page's account as the Page list gives it, or null where Instagram isn't offered. */
  account: () => { id: string; username: string; needsReconnect: boolean; aiGenerated: boolean | null; autoSync: boolean } | null,
  /** `savedFor`: the Page the saved movie is on. `readable`: it has a caption or description to write from. */
  movie: () => { id: string; failed: boolean; title: string; text: string; readable: boolean; savedFor: string | null; durationSec: number | null; videoBytes: number | null; hasThumbnail: boolean },
  pageId: () => string | null,
) {
  const chosen = new Map<string, { accountId: string; on: boolean; caption: string | null; aiGenerated: boolean | null; separate: boolean }>();
  /** They asked for a caption of Instagram's own, changed yet or not. */
  const separate = ref(false);
  const on = ref(false);
  /** Their own words; null while it follows the Facebook caption. */
  const own = ref<string | null>(null);
  const aiGenerated = ref<boolean | null>(null);
  const key = computed(() => `${movie().id}/${account()?.id ?? ""}`);

  async function load() {
    const k = key.value;
    const a = account();
    const mine = a && chosen.get(movie().id)?.accountId === a.id ? chosen.get(movie().id)! : null;
    // Trying a refused post again: the last answer counts, not automatic sync.
    on.value = !!a && !a.needsReconnect && (mine?.on ?? (a.autoSync && !movie().failed));
    own.value = mine?.caption ?? null;
    separate.value = mine?.separate ?? false;
    aiGenerated.value = mine?.aiGenerated ?? a?.aiGenerated ?? null;
    if (!a || mine || !movie().failed || !movie().id) return;
    const last = await instagramApi.copy(movie().id).catch(() => null);
    if (k === key.value && last?.copy && !last.copy.alone && !a.needsReconnect) on.value = true;
  }
  watch(key, load, { immediate: true });

  const caption = computed(() => own.value ?? movie().text);
  const cover = computed(() => (movie().hasThumbnail ? "Cover: this movie's thumbnail" : "Cover: a frame Instagram picks"));
  const reason = computed(() => unfit(movie()));
  function choose(part: { on?: boolean; caption?: string; aiGenerated?: boolean }) {
    const a = account();
    if (!a) return;
    if (part.on !== undefined) on.value = part.on;
    if (part.caption !== undefined) own.value = part.caption === movie().text ? null : part.caption;
    if (part.aiGenerated !== undefined) aiGenerated.value = part.aiGenerated;
    chosen.set(movie().id, { accountId: a.id, on: on.value, caption: own.value, aiGenerated: aiGenerated.value, separate: separate.value });
  }
  /** Instagram has a caption of its own: asked for, or one that differs (a caption AI wrote for it and they kept). */
  const ownWords = computed(() => separate.value || own.value !== null);
  /** "Own words" and "Use the shared caption". */
  function setOwn(to: boolean) {
    separate.value = to;
    if (!to) {
      own.value = null;
      words.forget();
    }
    choose({});
  }

  const active = computed(() => on.value && !!account() && !account()!.needsReconnect && !reason.value);
  const words = useInstagramWords(
    () => (active.value && pageId() && movie().savedFor === pageId() ? { pageId: pageId()!, movie: movie().id } : null),
    movie,
    { get: () => caption.value, set: (v) => choose({ caption: v }), follows: () => own.value === null },
  );
  const problem = computed(() => {
    if (!active.value) return null;
    if (words.problem.value) return words.problem.value;
    const wrong = captionProblem(caption.value);
    if (wrong) return wrong;
    if (aiGenerated.value === null) return "Answer “Made or changed with AI?” for Instagram.";
    return null;
  });
  /** What to send with the post: never undefined, so what the screen shows is what happens. */
  const ask = computed<InstagramAsk | null>(() => (active.value && !problem.value ? { accountId: account()!.id, caption: caption.value.trim(), aiGenerated: aiGenerated.value! } : null));
  return { account: computed(account), on, active, ownWords, words, aiGenerated, cover, reason, problem, ask, choose, setOwn };
}
