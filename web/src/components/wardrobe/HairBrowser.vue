<script setup lang="ts">
import { computed, ref } from "vue";
import type { HairDraft } from "../../composables/useHairDraft";
import { useSkeleton } from "../../composables/useSkeleton";
import { loadWardrobe, useWardrobe } from "../../lib/wardrobe";
import Icon from "../Icon.vue";
import WardrobeCard from "./WardrobeCard.vue";

/** The hairstyles to pick from, under their groups, with search (Figma 44 A, D, E). */
const props = defineProps<{ draft: HairDraft }>();
const { hair } = props.draft;
const { catalog, loadError } = useWardrobe();
const skeleton = useSkeleton(() => !catalog.value && !loadError.value);

const query = ref("");
const group = ref("");
const styles = computed(() => catalog.value?.hair.filter((h) => !h.archived) ?? []);
const groups = computed(() => catalog.value?.hairGroups.filter((g) => styles.value.some((h) => h.group === g)) ?? []);
const sections = computed(() => {
  const words = query.value.toLowerCase().split(/\s+/).filter(Boolean);
  return groups.value
    .filter((g) => !group.value || g === group.value)
    .map((g) => ({ name: g, styles: styles.value.filter((h) => h.group === g && words.every((w) => [h.name, h.prompt, ...h.tags].join(" ").toLowerCase().includes(w))) }))
    .filter((s) => s.styles.length);
});
/** "Down", "Short and medium" and "Half-up" need the noun; "Braids" is one. */
const what = computed(() => (!group.value ? "hairstyles" : /s$/.test(group.value) ? group.value.toLowerCase() : `${group.value.toLowerCase()} hairstyles`));
function clear() {
  query.value = "";
  group.value = "";
}
const phone = window.matchMedia("(max-width: 767px)").matches;
const message = "flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md px-3.5 py-3 text-small";
</script>

<template>
  <div>
    <label class="relative mb-4 block">
      <span class="sr-only">Search hairstyles</span>
      <Icon name="search" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-3" />
      <input v-model="query" type="search" class="field h-9 pl-9 max-md:h-[44px] max-md:text-[16px]" :placeholder="phone ? 'Search hairstyles' : 'Search hairstyles and tags'" />
    </label>

    <div v-if="catalog" class="mb-4 flex flex-wrap gap-2 max-md:-mx-5 max-md:flex-nowrap max-md:overflow-x-auto max-md:px-5 max-md:[scrollbar-width:none]" role="group" aria-label="Hairstyle group">
      <button
        v-for="g in ['', ...groups]"
        :key="g"
        type="button"
        :aria-pressed="group === g"
        class="h-8 shrink-0 rounded-full border px-3 text-small font-medium max-md:h-[44px] max-md:px-4"
        :class="group === g ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
        @click="group = g"
      >
        {{ g || "All" }}
      </button>
    </div>

    <p v-if="loadError" role="alert" class="notice notice-bad flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      Couldn't load the hairstyles.
      <button type="button" class="font-medium hover:underline max-md:min-h-[44px]" @click="loadWardrobe(true)">Try again</button>
    </p>
    <ul v-else-if="!catalog || skeleton" class="grid grid-cols-2 gap-x-3.5 gap-y-5 sm:grid-cols-4 lg:grid-cols-5" :class="{ invisible: !skeleton }" aria-label="Loading the hairstyles">
      <li v-for="i in 10" :key="i">
        <span class="bone block aspect-[4/5] rounded-md" />
        <span class="bone mt-2 block h-2.5 w-2/3 rounded" />
      </li>
    </ul>
    <div v-else-if="!sections.length" role="status" :class="message" class="border border-line-strong">
      {{ query.trim() ? `No ${what} match “${query.trim()}”.` : "No hairstyles yet." }}
      <button v-if="query || group" type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="clear">Clear filters</button>
    </div>
    <div v-else class="flex flex-col gap-6">
      <section v-for="s in sections" :key="s.name" :aria-label="s.name">
        <h3 v-if="!group" class="mb-2.5 text-small font-medium max-md:sr-only">{{ s.name }}</h3>
        <div class="grid grid-cols-2 gap-x-3.5 gap-y-5 sm:grid-cols-4 lg:grid-cols-5">
          <WardrobeCard v-for="h in s.styles" :key="h.id" :name="h.name" :image="h.image" icon="hair" :line="h.prompt" :picked="hair === h.id" @pick="draft.pick(h.id)" />
        </div>
      </section>
    </div>
  </div>
</template>
