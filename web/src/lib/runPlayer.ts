import { computed, onBeforeUnmount, ref, watch, type Ref } from "vue";
import type { NodeKind, PathStep, RunView } from "./automationApi";

/** What the canvas draws of a run: where the message has been, and where it is now. */
export interface Trace {
  passed: string[];
  current: string | null;
  /** What it is doing there: "Writing a reply · 4 s". */
  line: string;
  /** Where it was held back or failed. */
  stopped: { id: string; tone: "warn" | "bad" } | null;
}
export interface PanelStep extends PathStep {
  tone: "ok" | "now" | "warn" | "bad";
  /** How long it took, or has taken; empty when too short to matter. */
  time: string;
}

/** Checks take milliseconds; each is shown this long, or nobody would see them. */
const SHOWN_MS = 550;
/** A replay doesn't keep anyone waiting as long as the AI did. */
const REPLAY_AI_MS = 1600;
const DOING: Partial<Record<NodeKind, string>> = { trigger: "Waiting for more messages", agent: "Writing a reply", collect: "Writing a reply" };
const whole = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`;

/**
 * Plays a run step by step: a live one as it happens, catching up when it is ahead, or a finished one again.
 * `titleOf` and `kindOf` name the step a run is on, which is not in its path yet.
 */
export function useRunPlayer(run: Ref<RunView | null>, stepOf: (id: string) => { kind: NodeKind; title: string } | null) {
  const shown = ref(0); // how many steps of the path are behind it
  const replaying = ref(false);
  const now = ref(Date.now());
  let received = Date.now();
  let entered = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const steps = computed<PathStep[]>(() => {
    const r = run.value;
    if (!r) return [];
    const on = !r.finished && r.stepId && !r.path.some((p) => p.id === r.stepId) ? stepOf(r.stepId) : null;
    return on ? [...r.path, { id: r.stepId!, detail: "", ...on }] : r.path;
  });
  const done = computed(() => !!run.value?.finished && shown.value >= run.value.path.length);
  const at = computed(() => (done.value ? null : (steps.value[shown.value] ?? null)));

  function advance() {
    clearTimeout(timer);
    const r = run.value;
    const p = r?.path[shown.value];
    if (!p) return; // still there: the next answer from the server moves it on
    const slow = replaying.value && (p.kind === "agent" || p.kind === "collect");
    timer = setTimeout(
      () => {
        shown.value++;
        entered = Date.now();
        advance();
      },
      Math.max(0, (slow ? REPLAY_AI_MS : SHOWN_MS) - (Date.now() - entered)),
    );
  }
  function start(from: number) {
    clearTimeout(timer);
    shown.value = from;
    entered = Date.now();
    advance();
  }
  watch(run, (r, before) => {
    received = now.value = Date.now();
    if (r?.id !== before?.id) {
      replaying.value = false;
      start(0);
    } else advance();
  });
  /** A finished run, whole and still. */
  const showAll = () => start(run.value?.path.length ?? 0);
  function replay() {
    replaying.value = true;
    start(0);
  }

  const tick = setInterval(() => (now.value = Date.now()), 250);
  onBeforeUnmount(() => {
    clearInterval(tick);
    clearTimeout(timer);
  });

  const line = computed(() => {
    const [r, p] = [run.value, at.value];
    if (!r || !p) return "";
    const what = DOING[p.kind] ?? "";
    // The clock is real only while the run is truly on this step.
    return what && !r.finished && r.stepId === p.id ? `${what} · ${whole(r.stepMs + now.value - received)}` : what;
  });
  const stopped = computed<Trace["stopped"]>(() => {
    const r = run.value;
    if (!r || !done.value || !r.path.length) return null;
    if (r.outcome === "failed") return { id: r.path.at(-1)!.id, tone: "bad" };
    if (r.outcome !== "not_sent") return null;
    // Held back: the step that wrote the reply.
    return { id: (r.path.findLast((p) => p.kind === "agent" || p.kind === "collect" || p.kind === "saved_reply") ?? r.path.at(-1)!).id, tone: "warn" };
  });
  const trace = computed<Trace | null>(() => (run.value ? { passed: steps.value.slice(0, shown.value).map((p) => p.id), current: at.value?.id ?? null, line: line.value, stopped: stopped.value } : null));
  const panel = computed<PanelStep[]>(() => {
    const behind = steps.value.slice(0, shown.value).map((p): PanelStep => ({ ...p, tone: stopped.value?.id === p.id ? stopped.value.tone : "ok", time: p.ms && p.ms >= 950 ? whole(p.ms) : "" }));
    const [doing, time] = line.value.split(" · ");
    return at.value ? [...behind, { ...at.value, detail: doing || "Checking", tone: "now", time: time ?? "" }] : behind;
  });
  return { trace, panel, done, replay, showAll };
}
