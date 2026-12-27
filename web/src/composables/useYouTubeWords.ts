import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { ApiError, STOPPED } from "../api";
import { useAiReady } from "../lib/aiReady";
import { askProblem, bytesOf, DESCRIPTION_MAX_BYTES, forYouTube, TAGS_MAX, tagsLength, TITLE_MAX, youtubeApi, type SavedWords, type WordsFor, type YouTubeChoices } from "../lib/youtubeApi";
import { useAppStore } from "../stores/app";

export interface WordsText {
  title: string;
  description: string;
  hashtags: string[];
  tags: string[];
}
/** Null while a field still follows the video's own title and caption. */
type Edits = { [K in keyof WordsText]: WordsText[K] | null };
/**
 * loading: looking for words written before. none: nothing written yet. review: a new version waits for Keep or Undo.
 */
export type WordsState = "loading" | "none" | "writing" | "ready" | "review" | "stopped" | "failed" | "budget" | "nokey";

const blank = (): Edits => ({ title: null, description: null, hashtags: null, tags: null });
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/**
 * A video's title, description, hashtags and tags for YouTube (Figma 92). AI writes them once, by itself, when `target`
 * names a video and there is something to read; the server keeps them, so coming back costs nothing. Whatever is in the
 * fields once somebody or AI filled them is only replaced after Keep. Without AI they hold the video's own title and caption.
 *
 * `readable`: there is a caption or description. `settled`: it is saved, so writing may start without a press.
 *
 * `shared` (a movie's page, Figma 107): the video goes up with the movie's own title, caption and hashtags until the
 * person gives YouTube words of its own. Until then AI writes the tags and other titles only, and nothing is cut to fit:
 * what YouTube won't take is said instead.
 */
export function useYouTubeWords(target: () => WordsFor | null, source: () => { title: string; text: string; readable: boolean; settled: boolean }, opts: { shared?: boolean } = {}) {
  const store = useAppStore();
  const aiReady = useAiReady("text", () => target()?.pageId ?? null);
  const kept = reactive(new Map<string, Edits>());
  const key = computed(() => {
    const t = target();
    return t && `${t.pageId}/${t.movie ?? ""}/${t.video ?? ""}`;
  });
  const none = ref(blank());
  const edits = computed(() => (key.value && kept.get(key.value)) || none.value);
  /** Per video: YouTube has words of its own. Always so away from a movie's page. */
  const chose = ref<Record<string, boolean>>({});
  const own = computed(() => !opts.shared || !!chose.value[key.value ?? ""]);

  const state = ref<WordsState>("none");
  const saved = ref<SavedWords | null>(null);
  const next = ref<SavedWords | null>(null);
  const change = ref("");
  const startedAt = ref(0);
  const reason = ref("");
  /** Whether the server was asked for words written before. */
  let looked = false;
  let running: AbortController | null = null;

  const plain = (s: string) => s.replace(/[<>]/g, "").trim();
  const base = computed(() => (opts.shared ? { title: plain(source().title), description: plain(source().text) } : forYouTube(source().title, source().text)));
  const field = <K extends keyof WordsText>(k: K, fallback: () => WordsText[K]) => computed<WordsText[K]>({ get: () => (edits.value[k] as WordsText[K] | null) ?? fallback(), set: (v) => ((edits.value as WordsText)[k] = v) });
  const title = field("title", () => base.value.title);
  const description = field("description", () => base.value.description);
  const hashtags = field("hashtags", () => []);
  const tags = field("tags", () => []);
  const touched = computed(() => Object.values(edits.value).some((v) => v !== null));
  /** The caption is another one than the words were written from. */
  const outdated = computed(() => !!saved.value && !same(saved.value.from.text, source().text));

  /** With the movie's own words, only the tags are AI's. */
  function fill(w: SavedWords) {
    if (own.value) Object.assign(edits.value, { title: w.title, description: w.description, hashtags: [...w.hashtags], tags: [...w.tags] });
    else edits.value.tags = [...w.tags];
  }

  /** With the movie's own words the tags come with them (Figma 107): only a movie that has a caption and no tags starts by itself. */
  const mayStart = () => own.value || !!source().text.trim();
  /** Words written elsewhere for this video: the tags that came with the movie's words. */
  function take(words: SavedWords) {
    const ctl = running;
    running = null;
    ctl?.abort();
    looked = true;
    saved.value = words;
    next.value = null;
    reason.value = "";
    if (!own.value || !touched.value) fill(words);
    state.value = "ready";
  }

  async function look() {
    running?.abort();
    running = null;
    saved.value = next.value = null;
    change.value = reason.value = "";
    looked = false;
    const at = key.value;
    const t = target();
    if (!at || !t) return void (state.value = "none");
    if (!kept.has(at)) kept.set(at, blank());
    state.value = "loading";
    try {
      const { words } = await youtubeApi.words(t);
      if (key.value !== at) return;
      looked = true;
      saved.value = words;
      if (words) {
        // Words kept before the movie's own could be used are YouTube's own.
        if (opts.shared && !(at in chose.value)) chose.value[at] = !words.follows;
        if (!touched.value) fill(words);
        state.value = "ready";
      } else {
        state.value = "none";
        if (source().readable && mayStart()) void write();
      }
    } catch (e) {
      if (key.value !== at) return;
      reason.value = e instanceof Error ? e.message : String(e);
      state.value = "failed";
    }
  }

  async function write() {
    const at = key.value;
    const t = target();
    if (!at || !t || state.value === "writing") return;
    if (!looked) return look();
    if (!aiReady.value) return void (state.value = "nokey");
    const budget = store.aiBudget;
    if (budget?.level === "over" && budget.whenOver === "pause") return void (state.value = "budget");
    const ctl = (running = new AbortController());
    const mine = () => running === ctl;
    const follows = !own.value;
    const over = !follows && touched.value;
    next.value = null;
    reason.value = "";
    startedAt.value = Date.now();
    state.value = "writing";
    try {
      const { words } = await youtubeApi.writeWords(
        t,
        {
          title: source().title,
          text: source().text,
          ...(change.value.trim() && { change: change.value.trim() }),
          ...(over && { current: { title: title.value, description: description.value, hashtags: hashtags.value, tags: tags.value } }),
          ...(follows && { follows: true }),
        },
        ctl.signal,
      );
      if (!mine()) return;
      if (over) {
        next.value = words;
        state.value = "review";
      } else {
        saved.value = words;
        fill(words);
        change.value = "";
        state.value = "ready";
      }
    } catch (e) {
      if (!mine()) return;
      late.value = e instanceof ApiError && e.status === 504;
      reason.value = e instanceof Error ? e.message : String(e);
      if (ctl.signal.aborted || (e instanceof ApiError && e.status === STOPPED)) state.value = "stopped";
      else if (e instanceof ApiError && e.status === 403 && /AI budget/.test(e.message)) {
        state.value = "budget";
        void store.refreshBudget();
      } else state.value = "failed";
    } finally {
      if (mine()) running = null;
    }
  }
  const stop = () => running?.abort();

  function keep() {
    const t = target();
    if (!next.value || !t) return;
    fill(next.value);
    saved.value = next.value;
    next.value = null;
    change.value = "";
    state.value = "ready";
    // The fields have it already. If this fails, only the next visit shows the older version.
    void youtubeApi.keepWords(t).catch(() => undefined);
  }
  function undo() {
    next.value = null;
    state.value = saved.value ? "ready" : "none";
  }
  /** "Own words" and back. Going back keeps the tags; the words AI wrote for YouTube stay kept for another time. */
  function setOwn(on: boolean) {
    const at = key.value;
    const t = target();
    if (!opts.shared || own.value === on) return;
    const ctl = running;
    running = null;
    ctl?.abort();
    chose.value[at ?? ""] = on;
    next.value = null;
    change.value = reason.value = "";
    if (on) {
      if (saved.value) fill(saved.value);
    } else Object.assign(edits.value, { title: null, description: null, hashtags: null });
    if (state.value !== "loading") state.value = saved.value ? "ready" : "none";
    if (!saved.value || !t) return;
    if (on) delete saved.value.follows;
    else saved.value.follows = true;
    // If this fails, only the next visit starts from the other one.
    void youtubeApi.followWords(t, !on).catch(() => undefined);
  }
  /** The titles AI wrote, to swap in for the movie's own. */
  const titles = computed(() => (saved.value ? [saved.value.title, ...saved.value.others].filter((t, i, all) => t.trim() && all.indexOf(t) === i) : []));
  /** `from` takes the place of `to` among them, so it can be had back. */
  function swapTitle(to: string, from: string) {
    if (!saved.value) return;
    const all = [saved.value.title, ...saved.value.others].map((t) => (t === to ? from.trim() : t)).filter((t) => t);
    saved.value.title = all[0] ?? to;
    saved.value.others = all.slice(1);
  }
  /** Forgets what was typed, for a form that starts afresh each time it opens. */
  const reset = () => kept.clear();

  watch(key, look, { immediate: true });
  // The first caption was saved: now there is something to read.
  watch(
    () => source().settled,
    (on) => on && state.value === "none" && looked && !touched.value && mayStart() && void write(),
  );
  onBeforeUnmount(() => {
    const ctl = running;
    running = null;
    ctl?.abort();
  });

  /** The model ran into the time limit, which another try may not cure. */
  const late = ref(false);

  /** As it goes to YouTube: hashtags are the last line of the description. */
  const fullDescription = computed(() => [description.value.trim(), hashtags.value.join(" ")].filter(Boolean).join("\n\n"));
  const problem = (choices: YouTubeChoices) => {
    if (state.value === "loading") return "Getting the YouTube text…";
    if (state.value === "writing") return "AI is writing the YouTube text. Stop it to use your own.";
    if (state.value === "review") return "Keep or undo the new YouTube text.";
    if (tagsLength(tags.value) > TAGS_MAX) return `The YouTube tags are over ${TAGS_MAX} characters.`;
    if (!own.value && tooLong.value.title) return `The title has ${[...title.value.trim()].length} characters and YouTube takes ${TITLE_MAX}. Shorten it, or give YouTube its own words.`;
    if (!own.value && tooLong.value.description) return "The caption is too long for YouTube. Shorten it, or give YouTube its own words.";
    return askProblem(title.value, fullDescription.value, choices);
  };
  const tooLong = computed(() => ({
    title: [...title.value.trim()].length > TITLE_MAX,
    description: bytesOf(fullDescription.value) > DESCRIPTION_MAX_BYTES,
    tags: tagsLength(tags.value) > TAGS_MAX,
  }));
  return { state, saved, next, change, startedAt, reason, late, title, description, hashtags, tags, touched, outdated, readable: computed(() => source().readable), captioned: computed(() => !!source().text.trim()), tooLong, fullDescription, own, titles, problem, write, stop, keep, undo, reset, setOwn, swapTitle, take };
}
