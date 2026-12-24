import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { api, type PageVideo, type VideoKind } from "../api";
import { wordsOf } from "../lib/search";

type Cursors = Partial<Record<VideoKind, string>>;
/** Long enough to finish a word before Facebook is asked. */
const TYPING = 500;

/**
 * Search in videos older than the list has loaded (Figma 79). Facebook can't search them, so they are read in batches,
 * newest first, until some match. It starts by itself when nothing loaded matches, and otherwise when asked.
 */
export function useOlderVideos(o: {
  pageId: () => string | undefined;
  kinds: () => VideoKind[];
  query: () => string;
  /** The list has loaded, so what it lacks can be looked for. */
  ready: () => boolean;
  /** Where each kind's list ends. */
  start: () => Cursors;
  /** Something already matches. */
  matched: () => boolean;
  /** Already on the page, so not a new match. */
  known: (id: string) => boolean;
  onFound: (videos: PageVideo[], kind: VideoKind) => void;
}) {
  const found = ref<PageVideo[]>([]);
  const checked = shallowRef(new Set<string>());
  const back = ref<number | null>(null);
  const cursors = ref<Cursors | null>(null);
  const scanning = ref(false);
  const stopped = ref(false);
  const failed = ref<string | null>(null);
  const on = computed(() => wordsOf(o.query()).length > 0);
  const more = computed(() => o.kinds().some((k) => (cursors.value ?? o.start())[k]));
  /** Searching, or about to: a pause in typing is not "nothing found". */
  const looking = computed(() => on.value && (scanning.value || (o.ready() && !o.matched() && more.value && !stopped.value && !failed.value)));

  let run = 0;
  let abort: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function halt() {
    run++;
    abort?.abort();
    clearTimeout(timer);
    scanning.value = false;
  }
  function reset() {
    halt();
    found.value = [];
    checked.value = new Set();
    back.value = null;
    cursors.value = null;
    stopped.value = false;
    failed.value = null;
  }

  async function search() {
    const pageId = o.pageId();
    if (!pageId || !on.value) return;
    halt();
    const mine = run;
    const ctrl = (abort = new AbortController());
    const q = o.query().trim();
    const at: Cursors = { ...(cursors.value ?? o.start()) };
    scanning.value = true;
    stopped.value = false;
    failed.value = null;
    for (let hits = 0; !hits && !failed.value; ) {
      const asked = o.kinds().filter((k) => at[k]);
      if (!asked.length) break;
      const answers = await Promise.allSettled(asked.map((k) => api.searchVideos(pageId, k, q, at[k]!, ctrl.signal)));
      if (mine !== run) return;
      const seen = new Set(checked.value);
      answers.forEach((a, i) => {
        const k = asked[i]!;
        if (a.status === "rejected") {
          // Its cursor stays, so trying again carries on from here.
          failed.value = a.reason instanceof Error ? a.reason.message : String(a.reason);
          return;
        }
        for (const id of a.value.checked) seen.add(id);
        if (a.value.oldest) back.value = Math.min(back.value ?? Infinity, Date.parse(a.value.oldest));
        if (a.value.next) at[k] = a.value.next;
        else delete at[k];
        const fresh = a.value.videos.filter((v) => !o.known(v.id));
        // Facebook's Videos list has the Reels in it too: each shows once, as the Reel it is.
        const isReel = new Map(k === "reel" ? fresh.map((v) => [v.id, v]) : []);
        const had = new Set(found.value.map((v) => v.id));
        const add = fresh.filter((v) => !had.has(v.id));
        found.value = [...found.value.map((v) => isReel.get(v.id) ?? v), ...add];
        hits += add.length;
        if (add.length) o.onFound(add, k);
      });
      checked.value = seen;
      cursors.value = { ...at };
    }
    scanning.value = false;
  }
  function stop() {
    halt();
    stopped.value = true;
  }

  watch(
    [() => wordsOf(o.query()).join(" "), o.ready],
    ([now, ready], [before, wasReady]) => {
      // A longer search ("gold" to "golden") can only match less: what was found and how far it looked still hold,
      // so the list stays as it is instead of starting over. Anything else is a new search.
      const words = now.split(" ");
      if (ready && wasReady && before && before.split(" ").every((w) => words.some((n) => n.includes(w)))) {
        halt();
        stopped.value = false;
        failed.value = null;
      } else reset();
      if (!on.value || !ready) return;
      timer = setTimeout(() => {
        if (!o.matched() && more.value) void search();
      }, TYPING);
    },
    { immediate: true },
  );
  onBeforeUnmount(halt);

  return { on, found, checked, back, more, looking, stopped, failed, search, stop };
}
