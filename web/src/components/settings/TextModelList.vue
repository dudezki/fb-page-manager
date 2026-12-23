<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId } from "vue";
import type { ModelRatings, TextModel } from "../../api";
import { PRIVACY_NOTE } from "../../lib/aiModels";
import Icon from "../Icon.vue";
import ModelLogo from "../ModelLogo.vue";

/** The searchable list inside TextModelPicker. Settings is not on phones, so it has no phone layout. */
const props = defineProps<{ models: TextModel[]; ratings: ModelRatings; picked: string; defaultId: string | null; canMakeDefault?: boolean }>();
const emit = defineEmits<{ pick: [id: string]; makeDefault: [id: string]; close: [] }>();

const id = useId();
const searchEl = ref<HTMLInputElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const query = ref("");
const freeOnly = ref(false);
const active = ref(0);

const matches = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return props.models.filter((m) => (!freeOnly.value || m.free) && words.every((w) => `${m.name} ${m.id} ${m.owner}`.toLowerCase().includes(w)));
});
/** Recommended first; then the rest, with the model in use on top. */
const groups = computed(() => {
  if (query.value.trim() || freeOnly.value) return [{ title: "", models: matches.value }];
  const rest = matches.value.filter((m) => !m.recommended);
  return [
    { title: "Recommended", models: matches.value.filter((m) => m.recommended) },
    { title: "All models", models: [...rest.filter((m) => m.id === props.picked), ...rest.filter((m) => m.id !== props.picked)] },
  ].filter((g) => g.models.length);
});
const flat = computed(() => groups.value.flatMap((g) => g.models));
const current = computed(() => flat.value[active.value]);
const domId = (m: TextModel) => `${id}-${m.id.replace(/[^\w-]/g, "_")}`;
const reveal = () => nextTick(() => current.value && document.getElementById(domId(current.value))?.scrollIntoView({ block: "nearest" }));

onMounted(() => {
  active.value = Math.max(0, flat.value.findIndex((m) => m.id === props.picked));
  searchEl.value?.focus({ preventScroll: true });
  void reveal();
});

function filtered() {
  active.value = 0;
  if (listEl.value) listEl.value.scrollTop = 0;
}
function clear() {
  query.value = "";
  freeOnly.value = false;
  filtered();
  searchEl.value?.focus();
}
function onKey(e: KeyboardEvent) {
  const last = flat.value.length - 1;
  if (e.key === "ArrowDown") active.value = Math.min(active.value + 1, last);
  else if (e.key === "ArrowUp") active.value = Math.max(active.value - 1, 0);
  else if (e.key === "Enter") {
    if (current.value && e.shiftKey && props.canMakeDefault) emit("makeDefault", current.value.id);
    else if (current.value) emit("pick", current.value.id);
  } else if (e.key === "Escape") {
    e.stopPropagation();
    emit("close");
  } else return;
  e.preventDefault();
  void reveal();
}
</script>

<template>
  <div class="flex min-h-0 flex-col" @keydown.esc.stop="emit('close')">
    <div class="flex items-center gap-2 border-b border-line pr-2 pl-3">
      <Icon name="search" class="shrink-0 text-fg-3" />
      <input
        ref="searchEl"
        v-model="query"
        type="search"
        role="combobox"
        aria-expanded="true"
        :aria-controls="`${id}-list`"
        :aria-activedescendant="current ? domId(current) : undefined"
        aria-label="Search text models"
        :placeholder="`Search ${models.length} text models`"
        autocomplete="off"
        spellcheck="false"
        class="h-11 min-w-0 flex-1 bg-transparent text-small text-fg outline-none placeholder:text-fg-3"
        @input="filtered"
        @keydown="onKey"
      />
      <button
        type="button"
        class="h-7 shrink-0 rounded-full border px-2.5 text-cap font-medium transition-colors"
        :class="freeOnly ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
        :aria-pressed="freeOnly"
        @click="((freeOnly = !freeOnly), filtered())"
      >
        Free only
      </button>
    </div>

    <div v-if="!flat.length" class="px-4 py-5 text-small text-fg-2" role="status">
      No text model matches{{ query.trim() ? ` “${query.trim()}”` : "" }}.
      <button type="button" class="block pt-1.5 font-medium text-accent hover:underline" @click="clear">Clear search</button>
    </div>
    <div v-else :id="`${id}-list`" ref="listEl" role="listbox" aria-label="Text models" class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
      <div v-for="(g, gi) in groups" :key="g.title" role="group" :aria-label="g.title || 'Results'" :class="{ 'mt-1 border-t border-line pt-1': gi > 0 }">
        <p v-if="g.title" class="px-2 pt-2 pb-1 text-cap text-fg-3" aria-hidden="true">{{ g.title }}</p>
        <div
          v-for="m in g.models"
          :id="domId(m)"
          :key="m.id"
          role="option"
          :aria-selected="m.id === picked"
          class="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2"
          :class="m === current && 'bg-hover'"
          @mousemove="active = flat.indexOf(m)"
          @mousedown.prevent
          @click="emit('pick', m.id)"
        >
          <ModelLogo :provider="m.owner" :size="30" class="self-start" />
          <span class="min-w-0 flex-1">
            <span class="flex items-baseline justify-between gap-3">
              <span class="flex min-w-0 flex-wrap items-center gap-x-2">
                <span class="text-small font-medium break-words text-fg">{{ m.name }}</span>
                <span v-if="m.id === defaultId" class="rounded bg-accent/15 px-1.5 text-[11px] font-medium text-accent">Default</span>
                <span v-if="ratings[m.id]" class="tnum text-cap text-fg-2" :aria-label="`Rated ${ratings[m.id]!.average.toFixed(1)} of 5 from ${ratings[m.id]!.count} captions`">
                  <span class="text-[#f5b942]" aria-hidden="true">★</span> {{ ratings[m.id]!.average.toFixed(1) }} <span class="text-fg-3">({{ ratings[m.id]!.count }})</span>
                </span>
              </span>
              <span v-if="m.free" class="shrink-0 rounded bg-ok-soft px-1.5 text-[11px] font-medium text-ok">Free</span>
              <span v-else class="tnum shrink-0 text-cap" :class="m.price ? 'text-fg-2' : 'text-fg-3'">{{ m.price ?? "Price not listed" }}</span>
            </span>
            <span class="mt-0.5 block truncate text-cap text-fg-3">{{ m.recommended ? `${m.recommended} ` : "" }}{{ m.summary }}</span>
            <span v-if="m.privacy" class="block text-cap text-warn">{{ PRIVACY_NOTE[m.privacy] }}</span>
          </span>
          <Icon v-if="m.id === picked" name="check" :size="16" class="shrink-0 text-accent" />
          <span v-else class="w-4 shrink-0" aria-hidden="true" />
          <span v-if="canMakeDefault" class="grid size-8 shrink-0 place-items-center">
            <Icon v-if="m.id === defaultId" name="star" :size="16" class="fill-current text-[#f5b942]" />
            <button
              v-else
              type="button"
              tabindex="-1"
              class="grid size-full place-items-center rounded text-fg-3 transition-opacity hover:bg-raised hover:text-fg"
              :class="m === current ? 'opacity-100' : 'opacity-0'"
              :aria-label="`Make ${m.name} the default`"
              title="Make default (Shift+Enter)"
              @click.stop="emit('makeDefault', m.id)"
            >
              <Icon name="star" :size="16" />
            </button>
          </span>
        </div>
      </div>
    </div>

    <!-- The highlighted model in full: follows the mouse and the arrow keys, and its height never moves the list. -->
    <p v-if="current" class="h-[66px] shrink-0 overflow-y-auto border-t border-line px-3 py-2 text-cap text-fg-2">{{ current.description }}</p>
    <p class="shrink-0 border-t border-line px-3 py-2 text-cap text-fg-3">Prices per 1M tokens, from Vercel, updated daily</p>
  </div>
</template>
