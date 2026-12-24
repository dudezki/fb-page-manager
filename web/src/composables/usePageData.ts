import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ApiError, STOPPED } from "../api";
import { pageDataApi, type PageData, type PageDataField, type PageDataSuggestion } from "../lib/pageDataApi";
import { useAiJob } from "./useAiJob";

type NoteKey = "persona" | "audience";

/** What an AI activity line says after Stop: what was kept, and that the provider may still charge. */
export const STOPPED_NOTE = "Stopped · nothing saved. The provider may still charge for the part it finished.";

/**
 * A Page's own data, for the two places that show it: Home's Content plan and Audience tabs, and the Profile section
 * of the Page's settings. One request reads all of it (the Bio on Facebook, the Persona and Audience notes only the AI
 * reads, the plan, the ideas and the signals behind them), and one "Suggest from insights" writes suggestions for
 * every field plus the plan. Each place shows its own share; the rest is kept on the server for the other place.
 * The notes are the Persona and Audience of the Page's settings: Home saves the Audience note a moment after typing,
 * the settings form saves both with its own button. The Bio is saved to Facebook by hand.
 *
 * `pageId` is the Page to read, or null while there is none or it has no token.
 */
export function usePageData(pageId: () => string | null) {
  const data = ref<PageData | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);

  // ---- Fields ----
  const bio = ref("");
  const persona = ref("");
  const audience = ref("");
  const bioSaving = ref(false);
  const bioError = ref<string | null>(null);
  const bioSaved = ref(false);
  const bioChanged = computed(() => !!data.value?.profile && bio.value.trim() !== data.value.profile.about.trim());

  const noteRefs = { persona, audience };
  const saveState = ref<"saving" | "saved" | "failed" | null>(null);
  const pendingNotes: Partial<Record<NoteKey, string>> = {};
  let notesTimer: ReturnType<typeof setTimeout> | undefined;
  let notesPageId: string | null = null;

  async function flushNotes() {
    clearTimeout(notesTimer);
    const id = notesPageId;
    const patch = { ...pendingNotes };
    if (!id || !Object.keys(patch).length) return;
    for (const k of Object.keys(patch) as NoteKey[]) delete pendingNotes[k];
    saveState.value = "saving";
    try {
      const { notes } = await pageDataApi.saveNotes(id, patch);
      if (data.value && pageId() === id) data.value.notes = notes;
      saveState.value = "saved";
    } catch (e) {
      saveState.value = "failed";
      error.value = e instanceof Error ? e.message : String(e);
    }
  }
  function queueNote(key: NoteKey) {
    const id = pageId();
    if (!data.value || !id) return;
    if (noteRefs[key].value === data.value.notes[key]) return;
    notesPageId = id;
    pendingNotes[key] = noteRefs[key].value;
    saveState.value = null;
    clearTimeout(notesTimer);
    notesTimer = setTimeout(flushNotes, 800);
  }

  async function saveBio() {
    const id = pageId();
    if (!id || !data.value?.profile) return;
    bioSaving.value = true;
    bioError.value = null;
    try {
      const { about } = await pageDataApi.saveBio(id, bio.value);
      data.value.profile.about = about;
      bio.value = about;
      bioSaved.value = true;
      setTimeout(() => (bioSaved.value = false), 2000);
    } catch (e) {
      // Facebook may refuse (missing permission); the text stays in the field.
      bioError.value = e instanceof Error ? e.message : String(e);
    } finally {
      bioSaving.value = false;
    }
  }

  // ---- Load ----
  async function load() {
    await flushNotes();
    const id = pageId();
    data.value = null;
    error.value = null;
    bioError.value = null;
    saveState.value = null;
    if (!id) return;
    loading.value = true;
    try {
      const d = await pageDataApi.get(id);
      if (pageId() !== id) return;
      data.value = d;
      bio.value = d.profile?.about ?? "";
      persona.value = d.notes.persona;
      audience.value = d.notes.audience;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      loading.value = false;
    }
  }
  watch(pageId, load, { immediate: true });

  // ---- Suggestions ----
  const fieldValue = (f: PageDataField) => (f === "bio" ? bio.value : f === "persona" ? persona.value : audience.value);
  const suggestionFor = (f: PageDataField) => data.value?.suggestions.find((s) => s.field === f) ?? null;
  const busySuggestion = ref<string | null>(null);

  /**
   * Puts a suggestion's text in its field. `fill` is for a place that keeps the field itself: the Page's settings form
   * holds Persona and saves it with its own Save button, so there the note is not saved from here.
   */
  async function useSuggestion(s: PageDataSuggestion, fill?: (text: string) => void) {
    busySuggestion.value = s.id;
    try {
      await pageDataApi.setSuggestion(s.id, "used");
      if (fill) fill(s.proposed);
      else if (s.field === "bio") bio.value = s.proposed;
      else {
        noteRefs[s.field].value = s.proposed;
        queueNote(s.field);
      }
      data.value!.suggestions = data.value!.suggestions.filter((x) => x.id !== s.id);
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      busySuggestion.value = null;
    }
  }
  async function dismissSuggestion(s: PageDataSuggestion) {
    busySuggestion.value = s.id;
    try {
      await pageDataApi.setSuggestion(s.id, "dismissed");
      data.value!.suggestions = data.value!.suggestions.filter((x) => x.id !== s.id);
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      busySuggestion.value = null;
    }
  }

  /** Whether an AI call ended because the person pressed Stop. */
  const stopped = (e: unknown, ctl: AbortController | null) => (e instanceof ApiError && e.status === STOPPED) || !!ctl?.signal.aborted;
  const lastProvider = ref<string | null>(null);

  const suggestJob = useAiJob();
  let suggestCtl: AbortController | null = null;
  /**
   * Asks the Page's AI for new versions of every field, the plan and ideas. `summary` words the result for the place
   * that asked, from all the suggestions and the number of ideas that came back.
   */
  async function suggest(summary: (suggestions: PageDataSuggestion[], ideas: number) => string) {
    const id = pageId();
    if (!id || !data.value) return;
    await flushNotes();
    const ctl = (suggestCtl = new AbortController());
    suggestJob.start(["Reading insights and posts…", "Comparing what worked…", "Writing suggestions…", "Planning ideas…"]);
    try {
      const r = await pageDataApi.suggest(id, ctl.signal);
      if (pageId() !== id || !data.value) return;
      data.value.suggestions = r.suggestions;
      data.value.plan = r.plan;
      data.value.ideas = r.ideas;
      lastProvider.value = r.provider;
      suggestJob.done(`${summary(r.suggestions, r.ideas.length)} · ${r.provider}`);
    } catch (e) {
      suggestJob.fail(stopped(e, ctl) ? STOPPED_NOTE : e instanceof Error ? e.message : String(e));
    } finally {
      if (suggestCtl === ctl) suggestCtl = null;
    }
  }
  const stopSuggest = () => suggestCtl?.abort();

  onBeforeUnmount(() => {
    void flushNotes();
    suggestCtl?.abort();
  });

  // ---- What the suggestions were built from ----
  const dateFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const readsNote = computed(() => {
    const s = data.value?.signals;
    if (!s) return "";
    const parts = [];
    if (s.insightsTo) parts.push(`Insights to ${dateFmt.format(new Date(`${s.insightsTo}T12:00:00`))}`);
    parts.push(`${s.postCount} ${s.postCount === 1 ? "post" : "posts"} with insights in 90 days`);
    return parts.join(" · ");
  });

  return {
    data,
    loading,
    error,
    load,
    bio,
    persona,
    audience,
    bioSaving,
    bioError,
    bioSaved,
    bioChanged,
    saveBio,
    saveState,
    queueNote,
    flushNotes,
    fieldValue,
    suggestionFor,
    busySuggestion,
    useSuggestion,
    dismissSuggestion,
    suggestJob,
    suggest,
    stopSuggest,
    stopped,
    lastProvider,
    readsNote,
  };
}
