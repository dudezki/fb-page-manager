import { onBeforeUnmount, ref } from "vue";
import { ApiError, STOPPED } from "../api";

/**
 * Lets the person stop an artwork generation: aborts the request (the server then cancels its AI calls
 * and saves nothing) and shows a short "Stopped" note over the preview.
 */
export function useStopGeneration(noteMs = 4000) {
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stoppedNote = ref(false);

  /** Call when a generation starts; pass the returned signal to the request. */
  const begin = () => {
    controller?.abort();
    controller = new AbortController();
    clearTimeout(timer);
    stoppedNote.value = false;
    return controller.signal;
  };
  const stop = () => controller?.abort();
  /** True (and shows the note) when `e` is the error from a stopped request. */
  const handled = (e: unknown) => {
    if (!(e instanceof ApiError && e.status === STOPPED)) return false;
    stoppedNote.value = true;
    timer = setTimeout(() => (stoppedNote.value = false), noteMs);
    return true;
  };
  onBeforeUnmount(() => {
    controller?.abort();
    clearTimeout(timer);
  });
  return { begin, stop, handled, stoppedNote };
}
