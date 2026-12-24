<script setup lang="ts">
import { computed, ref } from "vue";
import type { HairDraft } from "../../composables/useHairDraft";
import { useSkeleton } from "../../composables/useSkeleton";
import { loadWardrobe, useWardrobe } from "../../lib/wardrobe";
import Icon from "../Icon.vue";
import UploadTile from "./UploadTile.vue";
import WardrobeCard from "./WardrobeCard.vue";
import EmptyState from "../EmptyState.vue";

/** The hairstyles to pick from, under their groups, with search (Figma 44 A, D, E). */
const props = defineProps<{ draft: HairDraft }>();
defineEmits<{ upload: [file: File] }>();
const { hair } = props.draft;
const { catalog, loadError } = useWardrobe();
const skeleton = useSkeleton(() => !catalog.value && !loadError.value);

const query = ref("");
const group = ref("");
const styles = computed(() => catalog.value?.hair.filter((h) => !h.archived) ?? []);
const groups = computed(() => ["Yours", ...(catalog.value?.hairGroups ?? [])].filter((g) => styles.value.some((h) => h.group === g)));
/** The group picked, unless it is gone: "Yours" goes with the last of yours. */
const chosen = computed(() => (groups.value.includes(group.value) ? group.value : ""));
const stylesOf = (g: string) => (g === "Yours" ? styles.value.filter((h) => h.own).reverse() : styles.value.filter((h) => h.group === g));
const sections = computed(() => {
  const words = query.value.toLowerCase().split(/\s+/).filter(Boolean);
  return groups.value
    .filter((g) => !chosen.value || g === chosen.value)
    .map((g) => ({ name: g, styles: stylesOf(g).filter((h) => words.every((w) => [h.name, h.prompt, ...h.tags].join(" ").toLowerCase().includes(w))) }))
    .filter((s) => s.styles.length);
});
/** "Down", "Short and medium" and "Half-up" need the noun; "Braids" is one. */
const what = computed(() => (!chosen.value || chosen.value === "Yours" ? "hairstyles" : /s$/.test(chosen.value) ? chosen.value.toLowerCase() : `${chosen.value.toLowerCase()} hairstyles`));
/** The upload tile leads the first section, not search results or a group it wouldn't land in. */
const uploadAt = computed(() => (!query.value.trim() && ["", "Yours"].includes(chosen.value) ? sections.value[0]?.name : null));
function clear() {
  query.value = "";
  group.value = "";
}
const phone = window.matchMedia("(max-width: 767px)").matches;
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
        :aria-pressed="chosen === g"
        class="h-8 shrink-0 rounded-full border px-3 text-small font-medium max-md:h-[44px] max-md:px-4"
        :class="chosen === g ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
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
    <EmptyState v-else-if="!sections.length && (query || chosen)" role="status" graphic="no-match" :title="query.trim() ? `No ${what} match “${query.trim()}”` : `No ${what} here`">
      <button type="button" class="btn btn-secondary max-md:h-11" @click="clear">Clear filters</button>
    </EmptyState>
    <EmptyState v-else-if="!sections.length" graphic="wardrobe" title="No hairstyles yet" />
    <div v-else class="flex flex-col gap-6">
      <section v-for="s in sections" :key="s.name" :aria-label="s.name">
        <h3 v-if="!chosen" class="mb-2.5 text-small font-medium max-md:sr-only">{{ s.name }}</h3>
        <div class="grid grid-cols-2 gap-x-3.5 gap-y-5 sm:grid-cols-4 lg:grid-cols-5">
          <UploadTile v-if="uploadAt === s.name" @file="$emit('upload', $event)" />
          <WardrobeCard v-for="h in s.styles" :key="h.id" :name="h.name" :image="h.image" icon="hair" :line="h.prompt" :picked="hair === h.id" @pick="draft.pick(h.id)" />
        </div>
      </section>
    </div>
  </div>
</template>
