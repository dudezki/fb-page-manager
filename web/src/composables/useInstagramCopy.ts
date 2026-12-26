import { computed, ref, watch } from "vue";
import { CAPTION_MAX, instagramApi, unfit, type InstagramAsk } from "../lib/instagramApi";

/**
 * "Also post to Instagram" for the movie being prepared (Figma 95 B). Off by default; nothing goes up until they confirm
 * the post. The caption starts from the Facebook one and follows it until they change it. What the person chose belongs
 * to that movie alone, and comes back when Facebook refuses the post.
 */
export function useInstagramCopy(
  /** The Page's account as the Page list gives it, or null where Instagram isn't offered. */
  account: () => { id: string; username: string; needsReconnect: boolean } | null,
  movie: () => { id: string; failed: boolean; text: string; durationSec: number | null; videoBytes: number | null; hasThumbnail: boolean },
) {
  const chosen = new Map<string, { accountId: string; on: boolean; caption: string | null; aiGenerated: boolean | null }>();
  const on = ref(false);
  /** Their own words; null while it follows the Facebook caption. */
  const own = ref<string | null>(null);
  const aiGenerated = ref<boolean | null>(null);
  const key = computed(() => `${movie().id}/${account()?.id ?? ""}`);

  async function load() {
    const k = key.value;
    const a = account();
    const mine = a && chosen.get(movie().id)?.accountId === a.id ? chosen.get(movie().id)! : null;
    on.value = !!mine?.on && !a?.needsReconnect;
    own.value = mine?.caption ?? null;
    aiGenerated.value = mine?.aiGenerated ?? null;
    if (!a || mine || !movie().failed || !movie().id) return;
    // Trying a refused post again: the last answer counts.
    const last = await instagramApi.copy(movie().id).catch(() => null);
    if (k === key.value && last?.copy && !a.needsReconnect) on.value = true;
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
    chosen.set(movie().id, { accountId: a.id, on: on.value, caption: own.value, aiGenerated: aiGenerated.value });
  }

  const active = computed(() => on.value && !!account() && !account()!.needsReconnect && !reason.value);
  const problem = computed(() => {
    if (!active.value) return null;
    const text = caption.value.trim();
    if ([...text].length > CAPTION_MAX) return `The Instagram caption has ${[...text].length} characters. Instagram takes ${CAPTION_MAX}.`;
    if ((text.match(/#[^\s#]+/g) ?? []).length > 30) return "The Instagram caption has more than 30 hashtags.";
    if ((text.match(/@[\w.]+/g) ?? []).length > 20) return "The Instagram caption has more than 20 @ mentions.";
    if (aiGenerated.value === null) return "Answer “Made or changed with AI?” for Instagram.";
    return null;
  });
  /** What to send with the post: never undefined, so what the screen shows is what happens. */
  const ask = computed<InstagramAsk | null>(() => (active.value && !problem.value ? { accountId: account()!.id, caption: caption.value.trim(), aiGenerated: aiGenerated.value! } : null));
  return { account: computed(account), on, caption, aiGenerated, cover, reason, problem, ask, choose };
}
