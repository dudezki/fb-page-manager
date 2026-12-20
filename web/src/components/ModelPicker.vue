<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from "vue";
import { IMAGE_MODELS, modelById, type ImageModelId } from "../lib/imageModels";
import { useAppStore } from "../stores/app";
import Icon from "./Icon.vue";
import ModelLogo from "./ModelLogo.vue";

/**
 * Searchable single-select for the artwork image model, with the Generate button beside it as one 48 px group.
 * The owner sets the default from the menu: the star on a hovered or active option, or Shift+Enter.
 * v-model is the model for this generation; v-model:default is the workspace default every new generation
 * starts on (only the owner can change it). The list itself is set in Settings → Artwork models.
 */
const model = defineModel<ImageModelId>({ required: true });
const defaultModel = defineModel<ImageModelId>("default", { required: true });
const props = defineProps<{
  disabled?: boolean;
  ratings?: Record<string, { average: number; count: number }>;
  /** Shows the 48 px generate square beside the select. */
  generateLabel?: string;
  generating?: boolean;
  canGenerate?: boolean;
}>();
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
      letters: false,
    },
);
const results = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? IMAGE_MODELS.value.filter((m) => `${m.label} ${m.description} ${m.price}`.toLowerCase().includes(q)) : IMAGE_MODELS.value;
});

async function openMenu() {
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

function pick(m: ImageModelId) {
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

const onOutside = (e: MouseEvent) => {
  if (open.value && root.value && !root.value.contains(e.target as Node)) close();
};
onMounted(() => document.addEventListener("mousedown", onOutside));
onBeforeUnmount(() => document.removeEventListener("mousedown", onOutside));
</script>

<template>
  <div ref="root" class="relative">
    <span :id="`${id}-label`" class="label mb-1.5 block">Image model</span>
    <div class="flex items-stretch gap-2">
      <button
        type="button"
        data-trigger
        class="field flex h-[48px] min-w-0 flex-1 items-center gap-3 py-0 text-left"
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
            <span v-if="model === defaultModel" class="rounded bg-accent/15 px-1.5 text-[11px] font-medium text-accent">Default</span>
          </span>
          <span class="tnum block truncate text-cap text-fg-3">
            <template v-if="ratingOf(current.id)"
              ><span class="text-[#f5b942]">★</span> {{ ratingOf(current.id)!.average.toFixed(1) }} ({{ ratingOf(current.id)!.count }}) · </template
            >{{ current.price }}
          </span>
        </span>
        <Icon name="chevron-down" class="shrink-0 text-fg-3 transition-transform duration-200" :class="{ 'rotate-180': open }" />
      </button>
      <button
        v-if="generateLabel"
        type="button"
        class="gen-btn group/gen relative grid size-[48px] shrink-0 place-items-center rounded-md transition-[transform,background-color,border-color] duration-150 active:scale-[0.94] disabled:cursor-not-allowed motion-reduce:transition-none"
        :class="
          generating
            ? 'border border-line-strong bg-raised hover:border-bad hover:bg-bad-soft focus-visible:border-bad focus-visible:bg-bad-soft'
            : 'bg-accent text-app hover:brightness-110 disabled:opacity-50'
        "
        :disabled="!generating && canGenerate === false"
        :aria-label="generating ? 'Stop generating' : generateLabel"
        :title="generating ? undefined : generateLabel"
        @click="generating ? emit('stop') : emit('generate')"
      >
        <span
          class="relative grid size-6 place-items-center transition-opacity duration-[120ms] motion-reduce:transition-none"
          :class="generating && 'group-hover/gen:opacity-0 group-focus-visible/gen:opacity-0'"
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
          <!-- Stop: shown on hover or keyboard focus while the AI works. -->
          <span
            class="absolute size-3.5 rounded-[3px] bg-bad opacity-0 transition-opacity duration-[120ms] group-hover/gen:opacity-100 group-focus-visible/gen:opacity-100 motion-reduce:transition-none"
            aria-hidden="true"
          />
          <span
            class="pointer-events-none absolute right-0 bottom-full mb-1.5 rounded-md bg-bad px-2 py-1 text-[11px] font-medium whitespace-nowrap text-app opacity-0 transition-opacity group-hover/gen:opacity-100 group-focus-visible/gen:opacity-100"
            aria-hidden="true"
            >Stop generating</span
          >
        </template>
      </button>
    </div>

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
          class="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2"
          :class="i === active ? 'bg-hover' : ''"
          @mouseenter="active = i"
          @mousedown.prevent
          @click="pick(m.id)"
        >
          <ModelLogo :provider="m.provider" :size="30" />
          <span class="min-w-0 flex-1">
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
            <span class="mt-0.5 block text-cap leading-snug text-fg-3">{{ m.description }}</span>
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
</template>
