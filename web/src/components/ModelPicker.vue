<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { IMAGE_MODELS, modelById, type ImageModelId } from "../lib/imageModels";
import { bestShape, shapeNote, SHAPES } from "../lib/shapes";
import type { Aspect } from "../lib/cropImage";
import { useAppStore } from "../stores/app";
import Icon from "./Icon.vue";
import AiKeyNotice from "./AiKeyNotice.vue";
import { useAiReady } from "../lib/aiReady";
import ModelLogo from "./ModelLogo.vue";

/**
 * The art generator's control bar: one 48 px box holding the searchable image-model select, the shape
 * menu (when v-model:aspect is given) and the Generate button.
 * The owner sets the default from the menu: the star on a hovered or active option, or Shift+Enter.
 * v-model is the model for this generation; v-model:default is the workspace default every new generation
 * starts on (only the owner can change it). The list itself is set in Settings → Artwork models.
 */
const model = defineModel<ImageModelId>({ required: true });
const defaultModel = defineModel<ImageModelId>("default", { required: true });
/** Shape of the next image. Leave it out and the bar has no shape menu. */
const aspect = defineModel<Aspect>("aspect");
const props = defineProps<{
  disabled?: boolean;
  /** The Page the picture is for, when it may not be the selected one. */
  pageId?: string | null;
  /** "reel" or "video": marks Facebook's own shape as "best" in the shape menu. */
  kind?: string;
  ratings?: Record<string, { average: number; count: number }>;
  /** Shows the generate button at the end of the bar. */
  generateLabel?: string;
  generating?: boolean;
  canGenerate?: boolean;
  /**
   * Reference images go with this generation (a character's set, clothes or background). Models that can't take
   * them stay listed but can't be picked, so the character isn't silently dropped.
   */
  needsReferences?: boolean;
}>();
const aiReady = useAiReady("pictures", () => props.pageId);
const emit = defineEmits<{ generate: []; stop: [] }>();
const gradientId = `${useId()}-g`;
const ratingOf = (id: string) => props.ratings?.[id];

const id = useId();
const root = ref<HTMLElement | null>(null);
const searchEl = ref<HTMLInputElement | null>(null);
const open = ref(false);
const query = ref("");
const active = ref(0);

const store = useAppStore();
const current = computed(
  () =>
    modelById(model.value) ?? {
      id: "",
      label: "Loading models…",
      gateway: "",
      provider: "",
      description: "",
      price: "",
    },
);
const results = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? IMAGE_MODELS.value.filter((m) => `${m.label} ${m.description} ${m.price}`.toLowerCase().includes(q)) : IMAGE_MODELS.value;
});

async function openMenu() {
  closeShape();
  open.value = true;
  query.value = "";
  active.value = Math.max(
    0,
    results.value.findIndex((m) => m.id === model.value),
  );
  await nextTick();
  searchEl.value?.focus();
}

function close(refocus = false) {
  open.value = false;
  if (refocus) root.value?.querySelector<HTMLButtonElement>("[data-trigger]")?.focus();
}

function makeDefault(m: ImageModelId) {
  if (store.isOwner && m !== defaultModel.value) defaultModel.value = m;
}

const unusable = (m: { references: boolean }) => !!props.needsReferences && !m.references;

/** The model swapped out because it can't use reference images (shown as one line under the bar). */
const switchedFrom = ref<string | null>(null);
watch(
  [() => props.needsReferences, model, () => IMAGE_MODELS.value.length],
  () => {
    const now = modelById(model.value);
    if (!props.needsReferences || !now?.id) return void (switchedFrom.value = null);
    if (!unusable(now)) return;
    const fallback = [modelById(defaultModel.value), ...IMAGE_MODELS.value].find((m) => m?.id && !unusable(m));
    if (!fallback) return; // none can: the view's own warning explains
    switchedFrom.value = now.label;
    model.value = fallback.id;
  },
  { immediate: true },
);

function pick(m: ImageModelId) {
  const option = modelById(m);
  if (option && unusable(option)) return;
  switchedFrom.value = null;
  model.value = m;
  close(true);
}

function onKey(e: KeyboardEvent) {
  if (e.key === "ArrowDown") {
    e.preventDefault();
    active.value = Math.min(active.value + 1, results.value.length - 1);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    active.value = Math.max(active.value - 1, 0);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const m = results.value[active.value];
    if (m && e.shiftKey) makeDefault(m.id);
    else if (m) pick(m.id);
  } else if (e.key === "Escape") {
    e.stopPropagation(); // close the menu, not the drawer around it
    close(true);
  }
}

// ---- Shape menu: a small listbox that keeps focus while open ---------------------------------
const shapeOpen = ref(false);
const shapeActive = ref(0);
const shapeList = ref<HTMLElement | null>(null);
const best = computed(() => bestShape(props.kind));
const shapeHint = (s: (typeof SHAPES)[number]) => (s.id === best.value ? `${s.hint} · best` : s.hint);
const currentShape = computed(() => SHAPES.find((s) => s.id === aspect.value) ?? SHAPES[0]!);

async function openShape() {
  close();
  shapeActive.value = Math.max(
    0,
    SHAPES.findIndex((s) => s.id === aspect.value),
  );
  shapeOpen.value = true;
  await nextTick();
  shapeList.value?.focus();
}

function closeShape(refocus = false) {
  if (!shapeOpen.value) return;
  shapeOpen.value = false;
  if (refocus) root.value?.querySelector<HTMLButtonElement>("[data-shape]")?.focus();
}

function pickShape(a: Aspect) {
  aspect.value = a;
  closeShape(true);
}

function onShapeTriggerKey(e: KeyboardEvent) {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    void openShape();
  }
}

function onShapeKey(e: KeyboardEvent) {
  const last = SHAPES.length - 1;
  if (e.key === "ArrowDown") shapeActive.value = Math.min(shapeActive.value + 1, last);
  else if (e.key === "ArrowUp") shapeActive.value = Math.max(shapeActive.value - 1, 0);
  else if (e.key === "Home") shapeActive.value = 0;
  else if (e.key === "End") shapeActive.value = last;
  else if (e.key === "Enter" || e.key === " ") pickShape(SHAPES[shapeActive.value]!.id);
  else if (e.key === "Escape") {
    e.stopPropagation(); // close the menu, not the drawer around it
    closeShape(true);
    e.preventDefault();
    return;
  } else if (e.key === "Tab") return void closeShape();
  else return;
  e.preventDefault();
}

const onOutside = (e: MouseEvent) => {
  if (!root.value || root.value.contains(e.target as Node)) return;
  if (open.value) close();
  closeShape();
};
onMounted(() => document.addEventListener("mousedown", onOutside));
onBeforeUnmount(() => document.removeEventListener("mousedown", onOutside));
</script>

<template>
  <AiKeyNotice v-if="!aiReady" to="make pictures with AI" />
  <div v-else ref="root">
    <div class="relative">
      <span :id="`${id}-label`" class="sr-only">Image model</span>
      <div class="flex h-[48px] items-stretch rounded-md border border-line-strong bg-app">
        <button
          type="button"
          data-trigger
          class="flex min-w-0 flex-1 items-center gap-3 rounded-l-[calc(var(--radius-md)-1px)] px-2.5 text-left outline-none transition-colors hover:bg-surface focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none"
          :class="open && 'bg-surface'"
          :aria-labelledby="`${id}-label`"
          aria-haspopup="listbox"
          :aria-expanded="open"
          :disabled="disabled"
          @click="open ? close() : openMenu()"
        >
          <ModelLogo :provider="current.provider" :size="30" />
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-2">
              <span class="truncate text-small font-medium text-fg">{{ current.label }}</span>
              <span v-if="model === defaultModel" class="rounded bg-accent/15 px-1.5 max-md:hidden text-[11px] font-medium text-accent">Default</span>
            </span>
            <span class="tnum block truncate text-cap text-fg-3">
              <template v-if="ratingOf(current.id)"
                ><span class="text-[#f5b942]">★</span> {{ ratingOf(current.id)!.average.toFixed(1) }} ({{ ratingOf(current.id)!.count }}) · </template
              >{{ current.price }}
            </span>
          </span>
          <Icon
            name="chevron-down"
            class="shrink-0 text-fg-3 transition-transform duration-200 motion-reduce:transition-none"
            :class="{ 'rotate-180': open }"
          />
        </button>
        <button
          v-if="aspect"
          type="button"
          data-shape
          class="flex shrink-0 items-center gap-2 border-l border-line-strong px-3 outline-none transition-colors hover:bg-surface focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none"
          :class="[shapeOpen && 'bg-surface', !generateLabel && 'rounded-r-[calc(var(--radius-md)-1px)]']"
          aria-haspopup="listbox"
          :aria-expanded="shapeOpen"
          :aria-controls="`${id}-shapes`"
          :aria-label="`Shape: ${currentShape.id}, ${shapeHint(currentShape)}`"
          :disabled="disabled"
          @click="shapeOpen ? closeShape() : openShape()"
          @keydown="onShapeTriggerKey"
        >
          <span class="grid size-5 shrink-0 place-items-center" aria-hidden="true">
            <span class="block rounded-[2px] border-[1.5px] border-fg-2" :style="{ width: `${currentShape.w}px`, height: `${currentShape.h}px` }" />
          </span>
          <span class="tnum text-small font-medium text-fg">{{ currentShape.id }}</span>
          <Icon
            name="chevron-down"
            class="shrink-0 text-fg-3 transition-transform duration-200 motion-reduce:transition-none"
            :class="{ 'rotate-180': shapeOpen }"
          />
        </button>
        <button
          v-if="generateLabel"
          type="button"
          class="gen-btn group/gen relative grid w-[52px] shrink-0 place-items-center rounded-r-[calc(var(--radius-md)-1px)] outline-none transition-colors duration-150 disabled:cursor-not-allowed motion-reduce:transition-none"
          :class="
            generating
              ? 'border-l border-line-strong bg-raised hover:bg-bad-soft focus-visible:bg-bad-soft focus-visible:shadow-[inset_0_0_0_2px_var(--color-bad)]'
              : 'bg-accent text-app hover:brightness-110 focus-visible:shadow-[inset_0_0_0_2px_var(--color-fg)] disabled:opacity-50'
          "
          :disabled="!generating && canGenerate === false"
          :aria-label="generating ? 'Stop generating' : generateLabel"
          :title="generating ? undefined : generateLabel"
          @click="generating ? emit('stop') : emit('generate')"
        >
          <span
            class="relative grid size-6 place-items-center transition-opacity duration-[120ms] motion-reduce:transition-none"
            :class="generating && 'group-hover/gen:opacity-0 group-focus-visible/gen:opacity-0 [@media(hover:none)]:opacity-0'"
            aria-hidden="true"
          >
            <svg viewBox="0 0 24 24" class="size-5" :class="generating ? 'ai-twinkle' : 'gen-spark'">
              <defs>
                <linearGradient :id="gradientId" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
                  <stop stop-color="var(--color-ai-1)" />
                  <stop offset="1" stop-color="var(--color-ai-2)" />
                </linearGradient>
              </defs>
              <path
                :fill="generating ? `url(#${gradientId})` : 'currentColor'"
                d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"
              />
            </svg>
            <span v-if="generating" class="ai-orbit absolute inset-0"
              ><span class="absolute top-0 left-1/2 size-1 -translate-x-1/2 rounded-full bg-[var(--color-ai-2)]"
            /></span>
          </span>
          <template v-if="generating">
            <!-- Stop: shown on hover or keyboard focus while the AI works; always on touch screens, which have no hover. -->
            <span
              class="absolute size-3.5 rounded-[3px] bg-bad opacity-0 transition-opacity duration-[120ms] [@media(hover:none)]:opacity-100 group-hover/gen:opacity-100 group-focus-visible/gen:opacity-100 motion-reduce:transition-none"
              aria-hidden="true"
            />
            <span
              class="pointer-events-none absolute top-full right-0 z-20 mt-1.5 rounded-md bg-bad px-2 py-1 text-[11px] font-medium whitespace-nowrap text-app opacity-0 transition-opacity group-hover/gen:opacity-100 group-focus-visible/gen:opacity-100"
              aria-hidden="true"
              >Stop generating</span
            >
          </template>
        </button>
      </div>

      <ul
        v-if="shapeOpen"
        :id="`${id}-shapes`"
        ref="shapeList"
        role="listbox"
        tabindex="-1"
        aria-label="Shape"
        :aria-activedescendant="`${id}-shape-${SHAPES[shapeActive]!.id}`"
        class="absolute top-full right-0 z-30 mt-1 w-52 rounded-lg border border-line-strong bg-raised p-1 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)] outline-none"
        @keydown="onShapeKey"
        @blur="closeShape()"
      >
        <li
          v-for="(s, i) in SHAPES"
          :id="`${id}-shape-${s.id}`"
          :key="s.id"
          role="option"
          :aria-selected="s.id === aspect"
          class="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 max-md:h-11"
          :class="i === shapeActive ? 'bg-hover' : ''"
          @mouseenter="shapeActive = i"
          @mousedown.prevent
          @click="pickShape(s.id)"
        >
          <span class="grid size-5 shrink-0 place-items-center" aria-hidden="true">
            <span
              class="block rounded-[2px] border-[1.5px]"
              :class="s.id === aspect ? 'border-accent' : 'border-fg-3'"
              :style="{ width: `${s.w}px`, height: `${s.h}px` }"
            />
          </span>
          <span class="tnum text-small font-medium text-fg">{{ s.id }}</span>
          <span class="min-w-0 flex-1 truncate text-cap text-fg-3">{{ shapeHint(s) }}</span>
          <Icon v-if="s.id === aspect" name="check" :size="16" class="shrink-0 text-accent" />
        </li>
      </ul>

      <div
        v-if="open"
        class="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-line-strong bg-raised shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]"
      >
        <div class="flex items-center gap-2 border-b border-line px-3">
          <Icon name="search" class="text-fg-3" />
          <input
            ref="searchEl"
            v-model="query"
            type="search"
            role="combobox"
            :aria-controls="`${id}-list`"
            aria-expanded="true"
            :aria-activedescendant="results[active] ? `${id}-opt-${results[active]!.id}` : undefined"
            aria-label="Search image models"
            placeholder="Search models"
            autocomplete="off"
            class="h-10 flex-1 bg-transparent text-small text-fg outline-none placeholder:text-fg-3"
            @input="active = 0"
            @keydown="onKey"
          />
        </div>
        <ul :id="`${id}-list`" role="listbox" :aria-labelledby="`${id}-label`" class="max-h-80 overflow-y-auto p-1">
          <li
            v-for="(m, i) in results"
            :id="`${id}-opt-${m.id}`"
            :key="m.id"
            role="option"
            :aria-selected="m.id === model"
            :aria-disabled="unusable(m) || undefined"
            class="flex items-center gap-3 rounded-md px-2 py-2"
            :class="[i === active ? 'bg-hover' : '', unusable(m) ? 'cursor-not-allowed' : 'cursor-pointer']"
            @mouseenter="active = i"
            @mousedown.prevent
            @click="pick(m.id)"
          >
            <ModelLogo :provider="m.provider" :size="30" :class="unusable(m) && 'opacity-40'" />
            <span class="min-w-0 flex-1" :class="unusable(m) && 'opacity-50'">
              <span class="flex items-baseline justify-between gap-2">
                <span class="flex items-center gap-2">
                  <span class="text-small font-medium text-fg">{{ m.label }}</span>
                  <span v-if="m.id === defaultModel" class="rounded bg-accent/15 px-1.5 text-[11px] font-medium text-accent">Default</span>
                  <span
                    v-if="ratingOf(m.id)"
                    class="tnum text-cap text-fg-2"
                    :aria-label="`Rated ${ratingOf(m.id)!.average.toFixed(1)} of 5 from ${ratingOf(m.id)!.count} drafts`"
                  >
                    <span class="text-[#f5b942]" aria-hidden="true">★</span>
                    {{ ratingOf(m.id)!.average.toFixed(1) }}
                    <span class="text-fg-3">({{ ratingOf(m.id)!.count }})</span>
                  </span>
                </span>
                <span class="tnum shrink-0 text-cap text-fg-3">{{ m.price }}</span>
              </span>
              <span v-if="unusable(m)" class="mt-0.5 block text-cap leading-snug text-fg-3">Can't use reference images, so your character and photos wouldn't be sent.</span>
              <span v-else class="mt-0.5 block text-cap leading-snug text-fg-3">{{ m.description }}</span>
            </span>
            <Icon v-if="m.id === model" name="check" :size="16" class="shrink-0 text-accent" />
            <span v-else class="w-4 shrink-0" aria-hidden="true" />
            <span v-if="store.isOwner" class="grid size-8 shrink-0 place-items-center">
              <Icon v-if="m.id === defaultModel" name="star" :size="16" class="fill-current text-[#f5b942]" />
              <button
                v-else
                type="button"
                tabindex="-1"
                class="group/star relative grid size-8 place-items-center rounded-md border border-line-strong bg-raised text-fg-2 hover:text-fg"
                :class="i === active ? 'visible' : 'invisible'"
                :aria-label="`Use ${m.label} as default`"
                @mousedown.prevent
                @click.stop="makeDefault(m.id)"
              >
                <Icon name="star" :size="16" />
                <span
                  class="pointer-events-none absolute right-0 bottom-full mb-1.5 rounded-md bg-fg px-2 py-1 text-[11px] font-medium whitespace-nowrap text-app opacity-0 transition-opacity group-hover/star:opacity-100"
                  aria-hidden="true"
                  >Use as default</span
                >
              </button>
            </span>
          </li>
          <li v-if="!results.length && query" class="px-2 py-3 text-center text-small text-fg-3">No model matches “{{ query }}”.</li>
          <li v-else-if="!results.length" class="px-2 py-3 text-center text-small text-fg-3">
            No artwork models are set up.{{ store.isOwner ? " Add one in Settings → Artwork models." : " Ask the owner to add one." }}
          </li>
        </ul>
        <p v-if="store.isOwner && results.length" class="border-t border-line px-3 py-1.5 text-[11px] text-fg-3">
          Hover a model and click <span aria-hidden="true">☆</span> to make it the default, or press Shift + Enter.
        </p>
      </div>
    </div>
    <p v-if="switchedFrom" role="status" class="mt-1.5 text-cap text-fg-3">
      Switched to {{ current.label }}: {{ switchedFrom }} can't use reference images.
    </p>
    <p v-if="aspect && aspect !== best && shapeNote(kind)" class="mt-1.5 text-cap text-fg-3">{{ shapeNote(kind) }}</p>
  </div>
</template>
