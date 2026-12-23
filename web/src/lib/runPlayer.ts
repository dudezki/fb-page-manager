import { computed, onBeforeUnmount, ref, watch, type Ref } from "vue";
import { CAPABILITY, usedIn, type Capability, type NodeKind, type PathStep, type RunView, type Signs } from "./automationApi";
import type { ReplyStatus } from "./replyCards";

/** What the canvas draws of a run: where the message has been, and where it is now. */
export interface Trace {
  passed: string[];
  current: string | null;
  /** What it is doing there: "Writing a reply · 4 s". */
  line: string;
  /** Where it was held back or failed. */
  stopped: { id: string; tone: "warn" | "bad"; reason: string } | null;
  /** The step that is waiting for the customer to write. */
  waiting: string | null;
  /** What happened at each step it passed, and how long the slow ones took. */
  notes: Record<string, { detail: string; time: string; used: Capability[]; signs: Signs }>;
  /** The capability in use at the step it is on, and all used there so far. */
  using: Capability | null;
  used: Capability[];
  /** What the customer sees at the step it is on. */
  signs: Signs;
  /** What became of the reply; added by RunStage.vue, which knows the workflow. */
  reply?: ReplyStatus | null;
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
/** Each capability is shown for at least this long, and as in use for at most this long: then the reply is being written. */
const USE_MS = 900;
const IN_USE_MS = 2000;
const DOING: Partial<Record<NodeKind, string>> = { trigger: "Waiting for more", agent: "Writing a reply", collect: "Writing a reply" };
const timeOf = (p: PathStep) => (p.ms && p.ms >= 950 ? whole(p.ms) : "");
const whole = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`;

/**
 * Plays a run step by step: a live one as it happens, catching up when it is ahead, or a finished one again.
 * `stepOf` names the step a run is on, which is not in its path yet. `live`: the latest run, not one from the log.
 */
export function useRunPlayer(run: Ref<RunView | null>, stepOf: (id: string) => { kind: NodeKind; title: string } | null, live = false) {
  const shown = ref(0); // how many steps of the path are behind it
  const uses = ref(0); // how many capabilities of the step it is on have been shown
  const usedAt = ref(0);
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

  const used = computed<Capability[]>(() => {
    const p = steps.value[shown.value];
    if (!p) return [];
    return run.value!.path.includes(p) ? usedIn(p) : p.kind === "agent" ? (run.value!.using ?? []) : [];
  });

  const signs = computed<Signs>(() => {
    const p = at.value;
    return (p && (run.value!.path.includes(p) ? p.signs : p.kind === "agent" ? run.value!.signs : null)) ?? {};
  });

  function advance() {
    clearTimeout(timer);
    if (uses.value < used.value.length) {
      timer = setTimeout(
        () => {
          uses.value++;
          usedAt.value = now.value = Date.now();
          advance();
        },
        Math.max(0, uses.value ? USE_MS - (Date.now() - usedAt.value) : SHOWN_MS - (Date.now() - entered)),
      );
      return;
    }
    const r = run.value;
    const p = r?.path[shown.value];
    if (!p) return; // still there: the next answer from the server moves it on
    const slow = replaying.value && (p.kind === "agent" || p.kind === "collect");
    timer = setTimeout(
      () => {
        shown.value++;
        uses.value = 0;
        entered = Date.now();
        advance();
      },
      Math.max(0, uses.value ? USE_MS - (Date.now() - usedAt.value) : (slow ? REPLAY_AI_MS : SHOWN_MS) - (Date.now() - entered)),
    );
  }
  function start(from: number) {
    clearTimeout(timer);
    shown.value = from;
    uses.value = 0;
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

  const using = computed(() => (at.value && uses.value && now.value - usedAt.value < IN_USE_MS ? used.value[uses.value - 1]! : null));
  const line = computed(() => {
    const [r, p] = [run.value, at.value];
    if (!r || !p) return "";
    const what = using.value ? CAPABILITY[using.value].doing : (DOING[p.kind] ?? "");
    // The clock is real only while the run is truly on this step.
    return what && !r.finished && r.stepId === p.id ? `${what} · ${whole(r.stepMs + now.value - received)}` : what;
  });
  const stopped = computed<Trace["stopped"]>(() => {
    const r = run.value;
    if (!r || !done.value || !r.path.length) return null;
    if (r.outcome === "failed") return { id: r.path.at(-1)!.id, tone: "bad", reason: r.reason ?? "" };
    // Nobody was answered, and this is why: a check before the workflow, or a request to stop.
    if (r.outcome === "skipped" || (r.outcome === "handover" && r.reason === "asked to stop")) return { id: r.path.at(-1)!.id, tone: "warn", reason: r.reason ?? "" };
    if (r.outcome !== "not_sent") return null;
    // Held back: the step that wrote the reply.
    return { id: (r.path.findLast((p) => p.kind === "agent" || p.kind === "collect" || p.kind === "saved_reply") ?? r.path.at(-1)!).id, tone: "warn", reason: r.reason ?? "" };
  });
  const waiting = computed(() => {
    if (at.value?.kind === "trigger") return at.value.id;
    // It asked for details and the run ended there: the next message goes on from that step.
    const [r, last] = [run.value, run.value?.path.at(-1)];
    return live && done.value && last?.kind === "collect" && (r!.outcome === "sent" || r!.outcome === "test") ? last.id : null;
  });
  const trace = computed<Trace | null>(() => {
    if (!run.value) return null;
    const behind = steps.value.slice(0, shown.value);
    return {
      passed: behind.map((p) => p.id),
      current: at.value?.id ?? null,
      line: line.value,
      stopped: stopped.value,
      waiting: waiting.value,
      notes: Object.fromEntries(behind.map((p) => [p.id, { detail: p.detail, time: timeOf(p), used: usedIn(p), signs: p.signs ?? {} }])),
      using: using.value,
      used: used.value.slice(0, uses.value),
      signs: signs.value,
    };
  });
  const panel = computed<PanelStep[]>(() => {
    const behind = steps.value.slice(0, shown.value).map((p): PanelStep => ({ ...p, tone: stopped.value?.id === p.id ? stopped.value.tone : "ok", time: timeOf(p) }));
    const [doing, time] = line.value.split(" · ");
    return at.value ? [...behind, { ...at.value, detail: doing || "Checking", tone: "now", time: time ?? "" }] : behind;
  });
  return { trace, panel, done, replay, showAll };
}
