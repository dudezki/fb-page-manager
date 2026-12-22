import { onScopeDispose, ref, watch, type Ref } from "vue";
import { ApiError } from "../api";
import { wardrobeApi, type LookPreview, type LookRequest } from "../lib/wardrobeApi";

/** The exact prompt text for a pick, written by the server and asked for again shortly after each change. */
export function useWardrobePreview<T>(shown: Ref<LookRequest | null>, read: (r: LookPreview) => T | null) {
  const preview = ref<T | null>(null) as Ref<T | null>;
  /** `retry`: the request failed; otherwise the server refused the pick and says why. */
  const previewError = ref<{ text: string; retry: boolean } | null>(null);
  const previewing = ref(false);
  let run: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function loadPreview() {
    clearTimeout(timer);
    run?.abort();
    const pick = shown.value;
    previewError.value = null;
    if (!pick) {
      preview.value = null;
      previewing.value = false;
      return;
    }
    const mine = (run = new AbortController());
    previewing.value = true;
    try {
      const r = await wardrobeApi.preview(pick, mine.signal);
      if (!mine.signal.aborted) preview.value = read(r);
    } catch (e) {
      if (mine.signal.aborted) return;
      preview.value = null;
      const refused = e instanceof ApiError && e.status === 400;
      previewError.value = refused ? { text: e.message, retry: false } : { text: "Couldn't load the prompt preview.", retry: true };
    } finally {
      if (!mine.signal.aborted) previewing.value = false;
    }
  }
  /** On only while its tab is open, so nothing is asked for in the background. */
  const watching = ref(false);
  watch([shown, watching], ([now], [before]) => {
    clearTimeout(timer);
    if (!watching.value) return void run?.abort();
    if (!now) return void loadPreview();
    if (!before) preview.value = null;
    previewing.value = true;
    timer = setTimeout(loadPreview, 200);
  });
  onScopeDispose(() => {
    clearTimeout(timer);
    run?.abort();
  });
  return { preview, previewError, previewing, loadPreview, watching };
}
