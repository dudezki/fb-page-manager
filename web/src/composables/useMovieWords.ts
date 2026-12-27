import { onBeforeUnmount, ref, watch } from "vue";
import { api, ApiError, STOPPED, type AiRequestRef, type WordsNext, type WordsResult } from "../api";
import { useAppStore } from "../stores/app";

/** review: a rewrite waits for Keep or Undo. */
export type MovieWordsState = "idle" | "writing" | "review" | "stopped" | "failed" | "budget";

/**
 * A movie's words by AI, in one go (Figma 107): caption, hashtags, checks and titles, with YouTube's tags when the
 * video goes there with these words. The first version is the movie's at once; a rewrite of a caption that is already
 * there shows what changed and waits for Keep.
 *
 * `before` saves what is in the form; writing waits for it. `took` gets what became the movie's own.
 */
export function useMovieWords(o: {
  id: () => string | null;
  current: () => { caption: string; hashtags: string[] };
  /** The video goes to YouTube with these words. */
  tags: () => boolean;
  before: () => Promise<boolean>;
  took: (r: WordsResult) => void;
}) {
  const store = useAppStore();
  const state = ref<MovieWordsState>("idle");
  const next = ref<WordsNext | null>(null);
  const change = ref("");
  const startedAt = ref(0);
  const reason = ref("");
  /** The model ran into the time limit, which another try may not cure. */
  const late = ref(false);
  /** A change to a caption, not a first version: other steps on the activity line. */
  const changing = ref(false);
  /** The request behind the words just written, to rate them. */
  const request = ref<(AiRequestRef & { batchId: string }) | null>(null);
  let running: AbortController | null = null;

  function fail(e: unknown, stopped: boolean) {
    late.value = e instanceof ApiError && e.status === 504;
    reason.value = e instanceof Error ? e.message : String(e);
    if (stopped || (e instanceof ApiError && e.status === STOPPED)) state.value = "stopped";
    else if (e instanceof ApiError && e.status === 403 && /AI budget/.test(e.message)) {
      state.value = "budget";
      void store.refreshBudget();
    } else state.value = "failed";
  }

  async function write() {
    const id = o.id();
    if (!id || state.value === "writing") return;
    const budget = store.aiBudget;
    if (budget?.level === "over" && budget.whenOver === "pause") return void (state.value = "budget");
    const ctl = (running = new AbortController());
    const mine = () => running === ctl && o.id() === id;
    const ask = change.value.trim();
    next.value = null;
    reason.value = "";
    changing.value = !!ask && !!o.current().caption.trim();
    startedAt.value = Date.now();
    state.value = "writing";
    try {
      if (!(await o.before())) return void (mine() && (state.value = "idle"));
      if (!mine()) return;
      const r = await api.writeWords(id, { ...(ask && { change: ask }), current: o.current(), tags: o.tags() }, ctl.signal);
      if (!mine()) return;
      request.value = r.request && { ...r.request, batchId: id };
      if (r.next) {
        next.value = r.next;
        state.value = "review";
      } else {
        o.took(r);
        change.value = "";
        state.value = "idle";
      }
    } catch (e) {
      if (mine()) fail(e, ctl.signal.aborted);
    } finally {
      if (running === ctl) running = null;
    }
  }
  const stop = () => running?.abort();

  const keeping = ref(false);
  async function keep() {
    const id = o.id();
    if (!id || !next.value || keeping.value) return;
    keeping.value = true;
    try {
      const r = await api.keepWords(id);
      if (o.id() !== id) return;
      o.took(r);
      next.value = null;
      change.value = "";
      state.value = "idle";
    } catch (e) {
      if (o.id() === id) fail(e, false);
    } finally {
      keeping.value = false;
    }
  }
  function undo() {
    next.value = null;
    state.value = "idle";
  }

  const drop = () => {
    const ctl = running;
    running = null;
    ctl?.abort();
  };
  watch(o.id, () => {
    drop();
    next.value = request.value = null;
    change.value = reason.value = "";
    state.value = "idle";
  });
  onBeforeUnmount(drop);

  return { state, next, change, startedAt, reason, late, changing, request, keeping, write, stop, keep, undo };
}
