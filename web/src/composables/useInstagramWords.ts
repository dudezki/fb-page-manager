import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ApiError, STOPPED } from "../api";
import { useAiReady } from "../lib/aiReady";
import { instagramApi, type CaptionFor, type SavedCaption } from "../lib/instagramApi";
import { useAppStore } from "../stores/app";

/** loading: looking for a caption kept before. none: nothing written yet. review: a new version waits for Keep or Undo. */
export type CaptionState = "loading" | "none" | "writing" | "ready" | "review" | "stopped" | "failed" | "budget" | "nokey";
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/**
 * AI's help with an Instagram caption (Figma 102). It writes only on a press, and what it wrote replaces the caption only
 * after Keep. A kept version comes back the next time at no cost, unless the caption was already changed by then.
 */
export function useInstagramWords(
  target: () => CaptionFor | null,
  /** `text` is the Facebook caption; `readable`: that or a description is there to write from. */
  source: () => { title: string; text: string; readable: boolean },
  form: { get: () => string; set: (caption: string) => void; /** Still the Facebook caption: nobody changed it. */ follows: () => boolean; /** The caption was already decided, so a kept version never replaces it by itself. */ settled?: () => boolean },
) {
  const store = useAppStore();
  const aiReady = useAiReady("text", () => target()?.pageId ?? null);
  const key = computed(() => {
    const t = target();
    return t && `${t.pageId}/${t.movie ?? ""}/${t.video ?? ""}`;
  });
  const now = ref<CaptionState>("none");
  const saved = ref<SavedCaption | null>(null);
  const next = ref<SavedCaption | null>(null);
  const change = ref("");
  const startedAt = ref(0);
  const reason = ref("");
  /** The model ran into the time limit, which another try may not cure. */
  const late = ref(false);
  let running: AbortController | null = null;

  const state = computed<CaptionState>(() => (now.value === "none" && target() && !aiReady.value ? "nokey" : now.value));
  /** The Facebook caption is another one than this was written from. */
  const outdated = computed(() => !!saved.value && !same(saved.value.from, source().text));

  async function look() {
    const ctl = running;
    running = null;
    ctl?.abort();
    saved.value = next.value = null;
    change.value = reason.value = "";
    now.value = "none";
    const at = key.value;
    const t = target();
    if (!at || !t) return;
    now.value = "loading";
    // Not finding out is no reason to stop anyone: the caption is theirs, and they can still have one written.
    const kept = await instagramApi.caption(t).then((r) => r.caption, () => null);
    if (key.value !== at) return;
    saved.value = kept;
    if (kept && form.follows() && !form.settled?.()) form.set(kept.caption);
    now.value = kept ? "ready" : "none";
  }

  async function write() {
    const t = target();
    if (!t || now.value === "writing" || now.value === "loading") return;
    if (!aiReady.value) return void (now.value = "nokey");
    const budget = store.aiBudget;
    if (budget?.level === "over" && budget.whenOver === "pause") return void (now.value = "budget");
    const ctl = (running = new AbortController());
    const mine = () => running === ctl;
    const ask = change.value.trim();
    // A change to a version nobody kept yet is about that version.
    const current = next.value?.caption ?? form.get();
    next.value = null;
    reason.value = "";
    late.value = false;
    startedAt.value = Date.now();
    now.value = "writing";
    try {
      const { caption } = await instagramApi.writeCaption(t, { title: source().title, text: source().text, ...(ask && { change: ask, current }) }, ctl.signal);
      if (!mine()) return;
      next.value = caption;
      change.value = "";
      now.value = "review";
    } catch (e) {
      if (!mine()) return;
      late.value = e instanceof ApiError && e.status === 504;
      reason.value = e instanceof Error ? e.message : String(e);
      if (ctl.signal.aborted || (e instanceof ApiError && e.status === STOPPED)) now.value = "stopped";
      else if (e instanceof ApiError && e.status === 403 && /AI budget/.test(e.message)) {
        now.value = "budget";
        void store.refreshBudget();
      } else now.value = "failed";
    } finally {
      if (mine()) running = null;
    }
  }
  const stop = () => running?.abort();

  function keep() {
    const t = target();
    if (!next.value || !t) return;
    form.set(next.value.caption);
    saved.value = next.value;
    next.value = null;
    now.value = "ready";
    // The form has it already. If this fails, only the next visit shows the older version.
    void instagramApi.keepCaption(t).catch(() => undefined);
  }
  function undo() {
    next.value = null;
    now.value = saved.value ? "ready" : "none";
  }

  /** Back to the movie's own caption: what AI wrote for Instagram is no longer kept, so it doesn't come back by itself. */
  function forget() {
    const ctl = running;
    running = null;
    ctl?.abort();
    saved.value = next.value = null;
    change.value = reason.value = "";
    if (now.value !== "loading") now.value = "none";
    const t = target();
    if (t) void instagramApi.dropCaption(t).catch(() => undefined);
  }

  watch(key, look, { immediate: true });
  onBeforeUnmount(() => {
    const ctl = running;
    running = null;
    ctl?.abort();
  });

  /** Why the post has to wait. */
  const problem = computed(() => {
    if (now.value === "loading") return "Getting the Instagram caption…";
    if (now.value === "writing") return "AI is writing the Instagram caption. Stop it to use your own.";
    if (now.value === "review") return "Keep or undo the new Instagram caption.";
    return null;
  });
  const caption = computed({ get: form.get, set: form.set });
  return { state, saved, next, change, startedAt, reason, late, outdated, caption, follows: computed(form.follows), hasText: computed(() => !!source().text.trim()), readable: computed(() => source().readable), problem, write, stop, keep, undo, forget };
}
