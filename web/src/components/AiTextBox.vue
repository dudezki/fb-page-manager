<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { api, type PageSettings } from "../api";
import { aiOwner } from "../lib/aiLock";
import { renderMarkdown } from "../lib/markdown";
import { wordDiff } from "../lib/wordDiff";
import AiStatus from "./AiStatus.vue";
import Icon from "./Icon.vue";

/**
 * A prompt textarea with a small toolbar in its top-right corner: [preview | edit] and a wand that polishes the
 * text with AI. Any AI job (the wand, or the parent's Generate with AI through start()) runs in place: the text
 * dims under an overlay, then the result shows in the same box with new wording in blue, to Accept or Discard.
 * Nothing is saved here; Accept only changes the form.
 */
const props = withDefaults(
  defineProps<{
    label: string;
    /** What the text is, for messages: "instruction" or "rules". */
    noun: "instruction" | "instructions" | "rules";
    /** Remembers preview or edit per box, e.g. "page-instruction". */
    viewKey: string;
    rows?: number;
    maxlength?: number;
    mono?: boolean;
    placeholder?: string;
    /** The Page whose AI writes the polish; the workspace default when left out. */
    pageId?: string;
    ai?: Pick<PageSettings, "aiProvider" | "aiModel">;
    /** Replaces the wand's polish: it also writes when the box is empty, and says what it read and cost (Figma 52, A3). */
    write?: Pick<Job, "steps" | "fetch">;
  }>(),
  { rows: 8, maxlength: 12000, mono: false, placeholder: "" },
);
const text = defineModel<string>({ required: true });
const emit = defineEmits<{ accepted: [tag: string, meta: unknown]; discarded: [tag: string]; busy: [busy: boolean] }>();

interface Job {
  tag: string;
  steps: string[];
  fetch: (signal: AbortSignal) => Promise<{ text: string; meta?: unknown }>;
  /** Return true when the caller shows its own message for this error. */
  onError?: (e: unknown) => boolean;
}

type State = "idle" | "loading" | "error" | "review";
const me = Symbol(props.viewKey);
const state = ref<State>("idle");
const message = ref("");
const job = ref<Job | null>(null);
const result = ref<{ text: string; meta?: unknown } | null>(null);
const original = ref("");
const startedAt = ref(0);
const box = ref<HTMLTextAreaElement | null>(null);
const preview = ref<HTMLElement | null>(null);
const boxHeight = ref<number | null>(null);
let run = 0;
let abort: AbortController | null = null;

const viewStore = `pm.view.${props.viewKey}`;
const readView = () => {
  try {
    return localStorage.getItem(viewStore) === "preview" ? "preview" : "edit";
  } catch {
    return "edit";
  }
};
const view = ref<"edit" | "preview">(readView());

const runs = computed(() => (result.value ? wordDiff(original.value, result.value.text) : []));
const hadText = computed(() => !!original.value.trim());
const html = computed(() => renderMarkdown(text.value));
const othersBusy = computed(() => aiOwner.value !== null && aiOwner.value !== me);
const canPolish = computed(() => state.value === "idle" && !othersBusy.value && (!!props.write || !!text.value.trim()));
/** What a `write` job read and cost, under its result; "Stopped" after a stop. */
const written = computed(() => (job.value?.tag === "write" ? (result.value?.meta as { sources: string[]; model: string; cost: string | null } | undefined) : undefined));
const stopped = ref(false);
const plural = computed(() => props.noun !== "instruction");
const sizeStyle = computed(() => (boxHeight.value ? { height: `${boxHeight.value}px` } : { minHeight: `calc(${props.rows} * 1.65em + 1.25rem)` }));

function setState(s: State) {
  state.value = s;
  const busy = s === "loading" || s === "review";
  if (busy) aiOwner.value = me;
  else if (aiOwner.value === me) aiOwner.value = null;
  emit("busy", busy);
}

function measure() {
  const el = view.value === "edit" ? box.value : preview.value;
  if (el?.offsetHeight) boxHeight.value = el.offsetHeight;
}

function setView(v: "edit" | "preview", focus = false) {
  if (view.value === v) return;
  measure();
  view.value = v;
  try {
    localStorage.setItem(viewStore, v);
  } catch {
    /* private mode: the choice lasts until reload */
  }
  if (focus && v === "edit")
    requestAnimationFrame(() => {
      box.value?.focus();
      const end = text.value.length;
      box.value?.setSelectionRange(end, end);
    });
}

/** Typing while the preview has focus goes back to editing; the keystroke lands in the text. */
function previewKey(e: KeyboardEvent) {
  if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) setView("edit", true);
  else if (e.key === "Enter") {
    e.preventDefault();
    setView("edit", true);
  }
}

/** Runs an AI job on the text as it is now. */
async function start(j: Job) {
  if (othersBusy.value) return;
  const mine = ++run;
  abort?.abort();
  abort = new AbortController();
  job.value = j;
  original.value = text.value;
  measure();
  startedAt.value = Date.now();
  stopped.value = false;
  setState("loading");
  try {
    const r = await j.fetch(abort.signal);
    if (mine !== run) return;
    result.value = r;
    setState("review");
  } catch (e) {
    if (mine !== run) return;
    if (j.onError?.(e)) return setState("idle");
    message.value = e instanceof Error ? e.message : String(e);
    setState("error");
  }
}

function polish() {
  if (!canPolish.value) return;
  if (props.write) return void start({ tag: "write", ...props.write });
  void start({
    tag: "polish",
    steps: props.noun === "rules" ? ["Reading your rules…", "Polishing the wording…"] : ["Reading your instruction…", "Polishing the wording…"],
    fetch: (signal) =>
      api.polish(
        {
          kind: props.noun === "rules" ? "rules" : "instruction",
          text: text.value,
          pageId: props.pageId,
          ai: props.pageId && props.ai ? { aiProvider: props.ai.aiProvider, aiModel: props.ai.aiModel } : undefined,
        },
        signal,
      ),
  });
}

function cancel() {
  run++;
  abort?.abort();
  const tag = job.value?.tag ?? "";
  stopped.value = tag === "write";
  setState("idle");
  emit("discarded", tag);
}

function accept() {
  if (!result.value) return;
  text.value = result.value.text;
  emit("accepted", job.value?.tag ?? "", result.value.meta);
  result.value = null;
  setState("idle");
}

/** Puts the original text back exactly; it was never changed. */
function discard() {
  const tag = job.value?.tag ?? "";
  result.value = null;
  setState("idle");
  emit("discarded", tag);
}

function closeError() {
  const tag = job.value?.tag ?? "";
  setState("idle");
  emit("discarded", tag);
}

onBeforeUnmount(() => {
  run++;
  abort?.abort();
  if (aiOwner.value === me) aiOwner.value = null;
});

defineExpose({ start, busy: computed(() => state.value === "loading" || state.value === "review") });
</script>

<template>
  <div aria-live="polite">
    <div v-if="state === 'error'" role="alert" class="mb-3 flex items-start gap-3 rounded-lg bg-bad-soft px-4 py-3">
      <Icon name="alert" class="mt-0.5 text-bad" />
      <div class="min-w-0 flex-1">
        <p class="text-small font-medium">{{ job?.tag === "polish" ? "Couldn't polish it." : job?.tag === "write" ? "Couldn't write it." : "Couldn't get a draft." }}</p>
        <p class="mt-0.5 text-small text-fg-2">{{ message }} Your {{ noun }} {{ plural ? "are" : "is" }} unchanged.</p>
        <div class="mt-2.5 flex flex-wrap gap-2">
          <button type="button" class="btn btn-secondary" @click="job && start(job)">Try again</button>
          <button type="button" class="btn btn-ghost" @click="closeError">Close</button>
        </div>
      </div>
    </div>

    <div class="relative">
      <!-- Result ready: same box, read-only, new wording in blue. -->
      <div
        v-if="state === 'review' && result"
        class="field ai-reveal overflow-y-auto leading-relaxed whitespace-pre-wrap break-words outline-1 outline-accent [border-color:var(--color-accent)]"
        :class="mono ? 'font-mono text-cap' : ''"
        :style="sizeStyle"
        role="region"
        :aria-label="`AI version of the ${noun}. New wording is marked as inserted.`"
        tabindex="0"
      >
        <template v-for="(r, i) in runs" :key="i"
          ><ins v-if="r.added" class="text-accent no-underline">{{ r.text }}</ins
          ><span v-else>{{ r.text }}</span></template
        >
      </div>
      <div
        v-else-if="view === 'preview' && state !== 'loading'"
        ref="preview"
        class="field md-preview resize-y overflow-y-auto pr-28 break-words"
        :style="sizeStyle"
        role="region"
        :aria-label="`${label}, formatted preview. Press Enter or start typing to edit.`"
        tabindex="0"
        @dblclick="setView('edit', true)"
        @keydown="previewKey"
      >
        <div v-if="text.trim()" v-html="html" />
        <p v-else class="text-fg-3">Nothing to preview yet.</p>
      </div>
      <label v-else class="block">
        <span class="sr-only">{{ label }}</span>
        <textarea
          ref="box"
          v-model="text"
          :rows="rows"
          :maxlength="maxlength"
          :placeholder="placeholder"
          :spellcheck="!mono"
          :readonly="state === 'loading'"
          :aria-busy="state === 'loading' || undefined"
          class="field pr-28 leading-relaxed transition-opacity duration-200 motion-reduce:transition-none"
          :class="[mono && 'font-mono text-cap', state === 'loading' && 'opacity-30']"
          :style="boxHeight ? { height: `${boxHeight}px` } : undefined"
        />
      </label>

      <!-- Toolbar: preview / edit, then the wand. -->
      <div v-if="state !== 'review'" class="absolute top-2 right-4 flex items-center gap-1.5">
        <div v-if="state !== 'loading'" role="group" aria-label="View" class="flex gap-0.5 rounded-md border border-line-strong bg-raised p-0.5">
          <button
            v-for="o in [
              { v: 'preview', icon: 'eye', t: 'Preview formatting' },
              { v: 'edit', icon: 'code', t: 'Edit text' },
            ] as const"
            :key="o.v"
            type="button"
            class="grid h-6 w-7 place-items-center rounded-sm"
            :class="view === o.v ? 'bg-app text-fg' : 'text-fg-3 hover:text-fg'"
            :aria-pressed="view === o.v"
            :aria-label="o.t"
            :title="o.t"
            @click="setView(o.v, o.v === 'edit')"
          >
            <Icon :name="o.icon" :size="14" />
          </button>
        </div>
        <span class="group relative">
          <button
            type="button"
            class="grid size-8 place-items-center rounded-md border border-line-strong bg-raised text-accent transition-colors hover:border-accent hover:bg-accent-soft focus-visible:border-accent disabled:pointer-events-none disabled:opacity-40"
            :disabled="!canPolish"
            :aria-label="write ? `Write the ${noun} with AI` : `Polish the ${noun} with AI`"
            @click="polish"
          >
            <Icon name="wand" :size="15" />
          </button>
          <span
            role="tooltip"
            class="pointer-events-none absolute top-1/2 right-full mr-2 -translate-y-1/2 rounded-md border border-line-strong bg-raised px-2 py-1 text-cap font-medium whitespace-nowrap text-fg opacity-0 transition-opacity group-hover:opacity-100 group-has-focus-visible:opacity-100 motion-reduce:transition-none"
          >
            {{ write ? (text.trim() ? "Improve with AI" : "Write with AI") : text.trim() ? "Polish with AI" : `Write ${noun === "rules" ? "some rules" : "an instruction"} first` }}
          </span>
        </span>
      </div>

      <!-- Working: overlay on the existing text. -->
      <div v-if="state === 'loading'" class="pointer-events-none absolute inset-0 overflow-hidden rounded-md">
        <div
          class="absolute inset-0 bg-[linear-gradient(110deg,color-mix(in_srgb,var(--color-ai-1)_4%,transparent),color-mix(in_srgb,var(--color-ai-2)_10%,transparent),color-mix(in_srgb,var(--color-ai-1)_4%,transparent))]"
        />
        <div
          class="pointer-events-auto absolute top-3 left-3 flex max-w-[calc(100%-4.5rem)] items-center gap-1 rounded-full border border-line-strong bg-raised py-0.5 pr-1 pl-2.5"
        >
          <AiStatus state="working" :steps="job?.steps ?? []" :started-at="startedAt" class="min-w-0" />
          <button type="button" class="btn h-7 rounded-full px-2.5 text-small" :class="write ? 'bg-bad text-app hover:brightness-110' : 'btn-ghost'" @click="cancel">{{ write ? "Stop" : "Cancel" }}</button>
        </div>
        <div class="absolute inset-x-4 top-16 space-y-3" aria-hidden="true">
          <span v-for="w in ['72%', '86%', '58%', '66%', '50%']" :key="w" class="ai-ghost" :style="{ width: w }" />
        </div>
      </div>
    </div>

    <p v-if="stopped && state === 'idle'" class="mt-1.5 text-cap text-fg-3">Stopped · nothing changed. The provider may still charge for this.</p>
    <template v-if="state === 'review' && written">
      <p v-if="written.sources.length" class="mt-2 text-cap text-fg-2">Written from: {{ written.sources.join(" · ") }}</p>
      <p class="tnum mt-1 text-cap text-fg-3">{{ [written.model, written.cost].filter(Boolean).join(" · ") }}</p>
    </template>
    <div v-if="state === 'review'" class="mt-3 flex flex-wrap items-center gap-x-2 gap-y-2">
      <button type="button" class="btn bg-ok text-app hover:brightness-110" @click="accept"><Icon name="check" /> Accept</button>
      <button v-if="hadText || write" type="button" class="btn btn-secondary" @click="discard">Discard</button>
      <p v-if="hadText" class="ml-auto flex items-center gap-3.5 text-cap text-fg-3">
        <span class="flex items-center gap-1.5"><span class="size-2.5 rounded-sm bg-accent" aria-hidden="true" /> New wording</span>
        <span class="flex items-center gap-1.5"><span class="size-2.5 rounded-sm bg-fg" aria-hidden="true" /> Kept from yours</span>
      </p>
    </div>
  </div>
</template>
