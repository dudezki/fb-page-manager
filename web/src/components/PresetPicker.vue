<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { api, type ImagePreset } from "../api";
import Drawer from "./Drawer.vue";
import Icon from "./Icon.vue";

/**
 * Shot and mood for a post photo (Figma 32): one row shows the pick and opens a drawer listing every preset as a
 * card with a sample image and one line; hovering or focusing a card shows the exact line it adds to the prompt.
 * Sample images live in web/public/presets/<shot|mood>/<id>.jpg.
 */
const shot = defineModel<string | null>("shot", { required: true });
const mood = defineModel<string | null>("mood", { required: true });
defineProps<{ disabled?: boolean }>();

type Kind = "shot" | "mood";
const cache = shallowRef<{ shots: ImagePreset[]; moods: ImagePreset[] } | null>(null);
let loading: Promise<void> | null = null;
const loadError = ref<string | null>(null);
function load() {
  loading ??= api
    .imagePresets()
    .then((r) => void (cache.value = r))
    .catch((e) => {
      loading = null;
      loadError.value = e instanceof Error ? e.message : String(e);
    });
  return loading;
}
void load();

const sample = (kind: Kind, id: string) => `/presets/${kind}/${id}.jpg`;
const find = (kind: Kind, id: string | null) => (id ? (cache.value?.[kind === "shot" ? "shots" : "moods"].find((p) => p.id === id) ?? null) : null);
const summary = computed(() => [find("shot", shot.value)?.label, find("mood", mood.value)?.label].filter(Boolean).join(" · "));

// ---- Drawer: picks are local until "Use these" -------------------------------------------
const open = ref(false);
const tab = ref<Kind>("shot");
const pick = ref<Record<Kind, string | null>>({ shot: null, mood: null });
function openDrawer(start: Kind = "shot") {
  pick.value = { shot: shot.value, mood: mood.value };
  tab.value = start;
  open.value = true;
  void load();
}
function toggle(kind: Kind, id: string) {
  pick.value = { ...pick.value, [kind]: pick.value[kind] === id ? null : id };
}
function apply() {
  shot.value = pick.value.shot;
  mood.value = pick.value.mood;
  open.value = false;
}
function none() {
  shot.value = null;
  mood.value = null;
  open.value = false;
}
const list = computed(() => (tab.value === "shot" ? cache.value?.shots : cache.value?.moods) ?? []);
const pickSummary = computed(() => [find("shot", pick.value.shot)?.label, find("mood", pick.value.mood)?.label].filter(Boolean).join(" · ") || "Nothing picked");
const pickedLine = computed(() => find(tab.value, pick.value[tab.value])?.line ?? null);
const hideBroken = (e: Event) => ((e.target as HTMLImageElement).style.visibility = "hidden");
</script>

<template>
  <div>
    <button
      v-if="summary"
      type="button"
      class="flex w-full items-center gap-3 rounded-md border border-line-strong py-2 pr-3 pl-2 text-left hover:border-fg-3 disabled:opacity-60 max-md:min-h-14"
      :disabled="disabled"
      @click="openDrawer()"
    >
      <span class="flex shrink-0 gap-1.5" aria-hidden="true">
        <img v-if="shot" :src="sample('shot', shot)" alt="" class="h-[50px] w-10 rounded bg-raised object-cover" @error="hideBroken" />
        <img v-if="mood" :src="sample('mood', mood)" alt="" class="h-[50px] w-10 rounded bg-raised object-cover" @error="hideBroken" />
      </span>
      <span class="min-w-0 flex-1">
        <span class="block truncate text-body font-medium">{{ summary }}</span>
        <span class="block text-cap text-fg-3">Shot and mood</span>
      </span>
      <span class="text-small font-medium text-accent">Change</span>
    </button>
    <button
      v-else
      type="button"
      class="flex w-full items-center gap-3 rounded-md border border-dashed border-line-strong px-3 py-3 text-left hover:border-fg-3 disabled:opacity-60 max-md:min-h-12"
      :disabled="disabled"
      @click="openDrawer()"
    >
      <span class="flex-1 text-body font-medium text-fg-2">Choose a shot and mood</span>
      <span class="text-small font-medium text-accent">Browse</span>
    </button>

    <Drawer :open="open" title="Shot and mood" @close="open = false">
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div class="flex rounded-md bg-hover/40 p-0.5" role="tablist" aria-label="Preset type">
          <button
            v-for="k in ['shot', 'mood'] as const"
            :key="k"
            type="button"
            role="tab"
            :aria-selected="tab === k"
            class="h-7 rounded px-3 text-small font-medium capitalize max-md:h-10"
            :class="tab === k ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg'"
            @click="tab = k"
          >
            {{ k }}
            <span class="tnum font-normal text-fg-3">· {{ (k === "shot" ? cache?.shots : cache?.moods)?.length ?? "" }}</span>
          </button>
        </div>
        <button type="button" class="text-small font-medium text-accent hover:underline max-md:min-h-11" @click="none">None: write it yourself</button>
      </div>

      <p v-if="loadError" role="alert" class="text-small text-bad">Couldn't load the presets: {{ loadError }}</p>
      <ul v-else-if="!cache" class="grid grid-cols-2 gap-4 sm:grid-cols-4" aria-hidden="true">
        <li v-for="i in 8" :key="i" class="bone aspect-[4/5] rounded-md" />
      </ul>
      <div v-else role="radiogroup" :aria-label="tab === 'shot' ? 'Shot' : 'Mood'" class="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4">
        <button
          v-for="p in list"
          :key="p.id"
          type="button"
          role="radio"
          :aria-checked="pick[tab] === p.id"
          :aria-description="`Adds to the prompt: ${p.line}`"
          class="group/card min-w-0 text-left outline-none"
          @click="toggle(tab, p.id)"
        >
          <span
            class="relative block aspect-[4/5] overflow-hidden rounded-md border-2 bg-raised group-focus-visible/card:shadow-[0_0_0_2px_var(--color-accent)]"
            :class="pick[tab] === p.id ? 'border-accent' : 'border-transparent'"
          >
            <img :src="sample(tab, p.id)" alt="" loading="lazy" class="size-full object-cover" @error="hideBroken" />
            <!-- Tooltip: inside the card so the drawer never clips it -->
            <span
              class="pointer-events-none absolute inset-x-1 bottom-1 rounded bg-fg/95 px-2 py-1.5 text-[11px] leading-snug text-app opacity-0 transition-opacity duration-150 group-hover/card:opacity-100 group-focus-visible/card:opacity-100 motion-reduce:transition-none max-md:hidden"
              aria-hidden="true"
            >
              <span class="block font-semibold">Adds to the prompt</span>{{ p.line }}
            </span>
          </span>
          <span class="mt-1.5 flex items-center gap-1 text-small font-medium" :class="pick[tab] === p.id ? 'text-accent' : 'text-fg'">
            <span class="truncate">{{ p.label }}</span>
            <Icon v-if="pick[tab] === p.id" name="check" :size="14" class="shrink-0" />
          </span>
          <span class="block text-cap text-fg-3">{{ p.blurb }}</span>
        </button>
      </div>

      <template #footer>
        <div class="flex w-full flex-col gap-2">
          <p v-if="pickedLine" class="text-cap text-fg-2 md:hidden">
            <span class="block font-semibold text-fg-3">Adds to the prompt</span>{{ pickedLine }}
          </p>
          <div class="flex items-center gap-3">
            <span class="min-w-0 flex-1 truncate text-small text-fg-2">{{ pickSummary }}</span>
            <button type="button" class="btn btn-primary" @click="apply">Use these</button>
          </div>
        </div>
      </template>
    </Drawer>
  </div>
</template>
