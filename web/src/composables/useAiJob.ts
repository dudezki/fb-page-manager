import { onUnmounted, ref } from "vue";

export type AiJobState = "working" | "done" | "failed";

/** State for one AI job's activity line: working (steps and a timer), done (fades after 2 s), or failed. */
export function useAiJob() {
  const state = ref<AiJobState | null>(null);
  const label = ref("");
  const steps = ref<string[]>([]);
  const startedAt = ref(0);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function start(list: string[]) {
    clearTimeout(timer);
    state.value = "working";
    steps.value = list;
    label.value = "";
    startedAt.value = Date.now();
  }
  function done(text: string) {
    state.value = "done";
    label.value = text;
    timer = setTimeout(() => {
      if (state.value === "done") state.value = null;
    }, 2000);
  }
  function fail(text: string) {
    clearTimeout(timer);
    state.value = "failed";
    label.value = text;
  }
  function clear() {
    clearTimeout(timer);
    state.value = null;
  }
  onUnmounted(() => clearTimeout(timer));
  return { state, label, steps, startedAt, start, done, fail, clear };
}
