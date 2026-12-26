import { onBeforeUnmount, reactive, watch } from "vue";
import { ApiError, inboxApi, type ItemTranslation } from "../lib/inboxApi";

export interface Translating {
  state: "working" | "done" | "failed" | "stopped";
  /** Shown under the message. Hiding keeps the result, so showing it again costs nothing. */
  open: boolean;
  startedAt: number;
  result: ItemTranslation | null;
  error: string;
}

/** Translations of the messages in the open chat, by message id. Each is asked for once, and all are dropped when another chat opens. */
export function useTranslations(threadId: () => string) {
  const all = reactive(new Map<string, Translating>());
  const running = new Map<string, AbortController>();

  /** The one button: translate, stop, hide or show again. Resolves true when a translation came into view. */
  async function press(id: string): Promise<boolean> {
    const known = all.get(id);
    if (known?.state === "working") {
      running.get(id)?.abort();
      return false;
    }
    if (known?.state === "done") return (known.open = !known.open);
    const ctl = new AbortController();
    running.set(id, ctl);
    const base = { open: false, startedAt: Date.now(), result: null, error: "" };
    all.set(id, { ...base, state: "working" });
    // Another chat opened meanwhile: its answer has no place here.
    const mine = () => running.get(id) === ctl;
    try {
      const result = await inboxApi.translate(id, ctl.signal);
      if (!mine()) return false;
      all.set(id, { ...base, state: "done", open: !result.same, result });
      return !result.same;
    } catch (e) {
      if (!mine()) return false;
      const stopped = ctl.signal.aborted || (e instanceof ApiError && e.status === 499);
      all.set(id, { ...base, state: stopped ? "stopped" : "failed", error: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      if (mine()) running.delete(id);
    }
  }

  function clear() {
    const ctls = [...running.values()];
    running.clear();
    all.clear();
    for (const c of ctls) c.abort();
  }
  watch(threadId, clear);
  onBeforeUnmount(clear);
  return { of: (id: string) => all.get(id), press };
}
