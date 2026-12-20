<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from "vue";
import type { Page } from "../api";
import Icon from "./Icon.vue";

/** Searchable multi-select for Pages, with each Page's avatar. Same v-model as before: an array of Page ids. */
const model = defineModel<string[]>({ required: true });
const props = defineProps<{ pages: Page[]; legend: string }>();

const id = useId();
const root = ref<HTMLElement | null>(null);
const searchEl = ref<HTMLInputElement | null>(null);
const open = ref(false);
const query = ref("");
const active = ref(0);

const selected = computed(() => props.pages.filter((p) => model.value.includes(p.id)));
const results = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? props.pages.filter((p) => p.name.toLowerCase().includes(q)) : props.pages;
});
const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

function toggle(pageId: string) {
  model.value = model.value.includes(pageId) ? model.value.filter((x) => x !== pageId) : [...model.value, pageId];
}

async function openMenu() {
  open.value = true;
  query.value = "";
  active.value = 0;
  await nextTick();
  searchEl.value?.focus();
}

function close() {
  open.value = false;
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
    const p = results.value[active.value];
    if (p) toggle(p.id);
  } else if (e.key === "Escape") {
    close();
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
    <span :id="`${id}-label`" class="label">{{ legend }}</span>
    <p v-if="!pages.length" class="mt-1.5 text-small text-fg-3">No Pages yet. Connect one in Settings first.</p>

    <template v-else>
      <!-- Trigger: shows the chosen Pages -->
      <button
        type="button"
        class="field mt-1.5 flex min-h-10 w-full flex-wrap items-center gap-1.5 py-1.5 text-left"
        :aria-labelledby="`${id}-label`"
        aria-haspopup="listbox"
        :aria-expanded="open"
        @click="open ? close() : openMenu()"
      >
        <span v-if="!selected.length" class="flex-1 px-0.5 text-fg-3">Choose Pages</span>
        <span v-for="p in selected" :key="p.id" class="flex h-7 items-center gap-1.5 rounded-md bg-raised py-0.5 pr-1 pl-0.5 text-small text-fg">
          <img v-if="p.pictureUrl" :src="p.pictureUrl" alt="" class="size-6 rounded object-cover" />
          <span v-else class="grid size-6 place-items-center rounded bg-accent-soft text-[11px] font-semibold text-accent">{{ initials(p.name) }}</span>
          {{ p.name }}
          <span
            role="button"
            tabindex="-1"
            :aria-label="`Remove ${p.name}`"
            class="grid size-5 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg"
            @click.stop="toggle(p.id)"
          >
            <Icon name="x" :size="12" />
          </span>
        </span>
        <Icon name="chevron-down" class="ml-auto shrink-0 text-fg-3 transition-transform duration-200" :class="{ 'rotate-180': open }" />
      </button>

      <!-- Menu -->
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
            aria-label="Search Pages"
            placeholder="Search Pages"
            autocomplete="off"
            class="h-10 flex-1 bg-transparent text-small text-fg outline-none placeholder:text-fg-3"
            @input="active = 0"
            @keydown="onKey"
          />
          <span class="tnum text-cap text-fg-3">{{ selected.length }}/{{ pages.length }}</span>
        </div>
        <ul :id="`${id}-list`" role="listbox" aria-multiselectable="true" class="max-h-64 overflow-y-auto p-1">
          <li
            v-for="(p, i) in results"
            :id="`${id}-opt-${p.id}`"
            :key="p.id"
            role="option"
            :aria-selected="model.includes(p.id)"
            class="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-small"
            :class="i === active ? 'bg-hover' : ''"
            @mouseenter="active = i"
            @mousedown.prevent
            @click="toggle(p.id)"
          >
            <img v-if="p.pictureUrl" :src="p.pictureUrl" alt="" class="size-7 rounded-md object-cover" />
            <span v-else class="grid size-7 place-items-center rounded-md bg-accent-soft text-cap font-semibold text-accent">{{ initials(p.name) }}</span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-fg">{{ p.name }}</span>
              <span v-if="!p.connected" class="block text-cap text-fg-3">No token yet</span>
            </span>
            <span
              class="grid size-4.5 place-items-center rounded border"
              :class="model.includes(p.id) ? 'border-accent bg-accent text-accent-on' : 'border-line-strong'"
              aria-hidden="true"
            >
              <Icon v-if="model.includes(p.id)" name="check" :size="12" />
            </span>
          </li>
          <li v-if="!results.length" class="px-2 py-3 text-center text-small text-fg-3">No Page matches “{{ query }}”.</li>
        </ul>
      </div>
    </template>
  </div>
</template>
