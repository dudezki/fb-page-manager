import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import type { Batch } from "../api";
import { PLACE_NAME, todoApi, type MovieState, type Place, type TodoStates } from "../lib/todoApi";

/**
 * Where the selected Page's waiting movies already are: on Facebook, YouTube and Instagram (Figma 110). Super admin
 * only. The list marks come from the last reading of each platform; pressing a button reads that platform again.
 */
export const useTodoStore = defineStore("todo", () => {
  const pageId = ref<string | null>(null);
  const states = shallowRef<TodoStates | null>(null);
  const checking = ref(false);
  /** What "Check again" couldn't do, in one line. */
  const problem = ref<string | null>(null);
  /** Movies that are out everywhere are listed after all. */
  const showAll = ref(false);
  let run = 0;

  async function load(id: string | null) {
    const mine = ++run;
    if (id !== pageId.value) {
      states.value = null;
      problem.value = null;
      showAll.value = false;
    }
    pageId.value = id;
    if (!id) return;
    const r = await todoApi.states(id).catch(() => null); // the list still works without its marks
    if (mine === run && r) states.value = r;
  }
  const reload = () => load(pageId.value);

  /** Reads all three platforms now. */
  async function checkAgain() {
    const id = pageId.value;
    if (!id || checking.value) return;
    const mine = ++run;
    checking.value = true;
    problem.value = null;
    try {
      const { failed, ...r } = await todoApi.checkAll(id);
      if (mine !== run) return;
      states.value = r;
      if (failed.length) problem.value = `Couldn’t read ${list(failed.map((p) => PLACE_NAME[p]))}.`;
    } catch (e) {
      if (mine === run) problem.value = e instanceof Error ? e.message : String(e);
    } finally {
      checking.value = false;
    }
  }

  const of = (b: Pick<Batch, "id">): MovieState | null => states.value?.movies[b.id] ?? null;
  /** On every platform it can go to: nothing is left to do. */
  const isOut = (b: Pick<Batch, "id">) => {
    const s = of(b);
    return !!s && s.places.length > 0 && s.places.every((p) => p.mark === "done");
  };
  /** Left out of To do. */
  const hides = (b: Pick<Batch, "id">) => !showAll.value && isOut(b);
  const outCount = computed(() => Object.values(states.value?.movies ?? {}).filter((s) => s.places.length > 0 && s.places.every((p) => p.mark === "done")).length);

  function reset() {
    run++;
    pageId.value = null;
    states.value = null;
    problem.value = null;
    showAll.value = false;
  }
  return { pageId, states, checking, problem, showAll, load, reload, checkAgain, of, isOut, hides, outCount, reset };
});

/** "Facebook", "Facebook and YouTube", "Facebook, YouTube and Instagram". */
export const list = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
export type { Place };
