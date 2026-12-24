<script setup lang="ts">
import { computed, ref } from "vue";
import type { OutfitDraft } from "../../composables/useOutfitDraft";
import { useSkeleton } from "../../composables/useSkeleton";
import { itemIcon, loadWardrobe, useWardrobe } from "../../lib/wardrobe";
import type { WardrobeItem, WardrobeOutfit } from "../../lib/wardrobeApi";
import Drawer from "../Drawer.vue";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";
import UploadTile from "./UploadTile.vue";
import WardrobeCard from "./WardrobeCard.vue";
import EmptyState from "../EmptyState.vue";

/** The wardrobe to pick from: whole outfits, or single pieces, with search and filters (Figma 43 A, E, G, I). */
const props = defineProps<{ draft: OutfitDraft }>();
defineEmits<{ upload: [file: File] }>();
const { mode, outfit, custom } = props.draft;
const { catalog, loadError, items, attributes } = useWardrobe();
const skeleton = useSkeleton(() => !catalog.value && !loadError.value);

const MODES = [
  { id: "preset", label: "Preset outfit" },
  { id: "custom", label: "Custom outfit" },
] as const;

// ---- Filters, kept per mode ----
const query = ref({ preset: "", custom: "" });
const section = ref({ preset: "", custom: "" });
const occasion = ref({ preset: "", custom: "" });
const aesthetic = ref("");
const material = ref("");
const tag = ref("");
const ANY = { value: "", label: "Any" };
const pieces = computed(() => catalog.value?.items.filter((i) => !i.archived) ?? []);
const wholes = computed(() => catalog.value?.outfits.filter((o) => !o.archived) ?? []);
const kind = (k: string) => [ANY, ...(catalog.value?.attributes.filter((a) => a.kind === k && !a.archived).map((a) => ({ value: a.id, label: a.label })) ?? [])];
const occasions = computed(() => kind("occasion"));
const materials = computed(() => kind("material"));
const aesthetics = computed(() => [ANY, ...wholes.value.filter((o) => o.kind === "aesthetic").map((o) => ({ value: o.id, label: o.name }))]);
const tags = computed(() => [ANY, ...[...new Set(pieces.value.flatMap((i) => i.tags))].sort().map((t) => ({ value: t, label: t }))]);
const labelOf = (list: { value: string; label: string }[], id: string) => list.find((x) => x.value === id)?.label ?? "";

const words = computed(() => query.value[mode.value].toLowerCase().split(/\s+/).filter(Boolean));
const matches = (text: string) => words.value.every((w) => text.includes(w));
const names = computed(() => new Map(wholes.value.map((o) => [o.id, o.name])));
const itemText = (i: WardrobeItem) =>
  [i.name, i.prompt, ...i.tags, ...i.materials.map((m) => attributes.value.get(m)?.label ?? ""), ...i.aesthetics.map((a) => names.value.get(a) ?? "")].join(" ").toLowerCase();
const outfitText = (o: WardrobeOutfit) => [o.name, o.prompt ?? "", ...o.tags, ...(o.custom?.pieces.map((p) => items.value.get(p.id)?.name ?? "") ?? [])].join(" ").toLowerCase();

interface Card {
  id: string;
  name: string;
  image: string | null;
  icon: ReturnType<typeof itemIcon>;
  line: string | null;
}
const chips = computed(() =>
  mode.value === "custom" ? (catalog.value?.categories.map((c) => ({ id: c.id, label: c.label })) ?? []) : [...(wholes.value.some((o) => o.own) ? ["Yours"] : []), "Saved", ...new Set(wholes.value.filter((o) => o.kind !== "saved" && !o.own).map((o) => o.group))].map((g) => ({ id: g, label: g })),
);
/** The chip picked, unless it is gone: "Yours" goes with the last of yours. */
const chosen = computed(() => (chips.value.some((c) => c.id === section.value[mode.value]) ? section.value[mode.value] : ""));
/** The upload tile leads the first section, not search results or a group it wouldn't land in. */
const uploadAt = computed(() => (mode.value === "preset" && !query.value.preset.trim() && !occasion.value.preset && ["", "Yours"].includes(chosen.value) ? sections.value[0]?.id : null));
/** The cards on show, under their category or group. */
const sections = computed(() => {
  const only = chosen.value;
  const occ = occasion.value[mode.value];
  const cardsOf = (id: string): Card[] =>
    mode.value === "custom"
      ? pieces.value
          .filter(
            (i) =>
              i.category === id &&
              (!occ || i.occasions.includes(occ)) &&
              (!aesthetic.value || i.aesthetics.includes(aesthetic.value)) &&
              (!material.value || i.materials.includes(material.value)) &&
              (!tag.value || i.tags.includes(tag.value)) &&
              matches(itemText(i)),
          )
          .map((i) => ({ id: i.id, name: i.name, image: i.image, icon: itemIcon(i), line: i.prompt }))
      : wholes.value
          .filter((o) => (o.kind === "saved" ? "Saved" : o.group) === id && (!occ || o.occasions.includes(occ)) && matches(outfitText(o)))
          .map((o) => ({ id: o.id, name: o.name, image: o.image, icon: "hanger" as const, line: o.prompt }))
          [id === "Yours" ? "toReversed" : "slice"]();
  return chips.value
    .filter((c) => !only || c.id === only)
    .map((c) => ({ ...c, cards: cardsOf(c.id) }))
    .filter((s) => s.cards.length);
});
const count = computed(() => sections.value.reduce((n, s) => n + s.cards.length, 0));
const filtersOn = computed(() => (mode.value === "custom" ? [aesthetic.value, occasion.value.custom, material.value, tag.value] : [occasion.value.preset]).filter(Boolean).length);
const noneSaved = computed(() => mode.value === "preset" && section.value.preset === "Saved" && !wholes.value.some((o) => o.kind === "saved"));
const nothing = computed(() => {
  const only = chips.value.find((c) => c.id === chosen.value);
  const what = mode.value === "custom" ? (only?.label.toLowerCase() ?? "pieces") : only ? `${only.label.toLowerCase()} outfits` : "outfits";
  const q = query.value[mode.value].trim();
  return `No ${what}${q ? ` ${/wear$/.test(what) ? "matches" : "match"} “${q}”` : ""}${[
    mode.value === "custom" && aesthetic.value ? ` in ${labelOf(aesthetics.value, aesthetic.value)}` : "",
    mode.value === "custom" && material.value ? ` in ${labelOf(materials.value, material.value).toLowerCase()}` : "",
    mode.value === "custom" && tag.value ? ` tagged ${tag.value}` : "",
    occasion.value[mode.value] ? ` for ${labelOf(occasions.value, occasion.value[mode.value])}` : "",
  ].join("")}`;
});
function clearFilters() {
  occasion.value = { ...occasion.value, [mode.value]: "" };
  if (mode.value === "custom") aesthetic.value = material.value = tag.value = "";
}
function clearAll() {
  clearFilters();
  query.value = { ...query.value, [mode.value]: "" };
  section.value = { ...section.value, [mode.value]: "" };
}
const picked = (id: string) => (mode.value === "custom" ? custom.value.pieces.some((p) => p.id === id) : outfit.value === id);
const pick = (id: string) => (mode.value === "custom" ? props.draft.togglePiece(id) : props.draft.pickOutfit(id));

const sheet = ref(false);
const phone = window.matchMedia("(max-width: 767px)").matches;
</script>

<template>
  <div>
    <div class="mb-4 flex flex-wrap gap-3 max-md:gap-2">
      <div class="flex shrink-0 rounded-md bg-hover/40 p-0.5 max-md:w-full" role="group" aria-label="How to pick the outfit">
        <button
          v-for="m in MODES"
          :key="m.id"
          type="button"
          :aria-pressed="mode === m.id"
          class="h-8 rounded px-3 text-small font-medium max-md:h-[44px] max-md:flex-1"
          :class="mode === m.id ? 'bg-app text-fg' : 'text-fg-2 hover:text-fg'"
          @click="mode = m.id"
        >
          {{ m.label }}
        </button>
      </div>
      <label class="relative min-w-0 flex-1">
        <span class="sr-only">Search</span>
        <Icon name="search" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-3" />
        <input v-model="query[mode]" type="search" class="field h-9 pl-9 max-md:h-[44px] max-md:text-[16px]" :placeholder="(mode === 'custom' ? 'Search pieces' : 'Search outfits') + (phone ? '' : mode === 'custom' ? ', tags, materials' : ' and tags')" />
      </label>
      <Dropdown v-if="mode === 'preset'" v-model="occasion.preset" class="max-md:hidden" :options="occasions" label="Occasion" label-at="before" />
      <button type="button" class="btn btn-secondary h-[44px] md:hidden" @click="sheet = true">{{ filtersOn ? `Filter · ${filtersOn}` : "Filter" }}</button>
    </div>

    <div v-if="mode === 'custom'" class="mb-4 inline-flex max-w-full divide-x divide-line-strong rounded-md border border-line-strong max-md:hidden">
      <Dropdown v-model="aesthetic" :options="aesthetics" label="Aesthetic" label-at="before" grouped />
      <Dropdown v-model="occasion.custom" :options="occasions" label="Occasion" label-at="before" grouped />
      <Dropdown v-model="material" :options="materials" label="Material" label-at="before" grouped />
      <Dropdown v-model="tag" :options="tags" label="Tags" label-at="before" grouped />
    </div>

    <div v-if="catalog" class="mb-4 flex flex-wrap gap-2 max-md:-mx-5 max-md:flex-nowrap max-md:overflow-x-auto max-md:px-5 max-md:[scrollbar-width:none]" role="group" :aria-label="mode === 'custom' ? 'Category' : 'Outfit type'">
      <button
        v-for="c in [{ id: '', label: 'All' }, ...chips]"
        :key="c.id"
        type="button"
        :aria-pressed="chosen === c.id"
        class="h-8 shrink-0 rounded-full border px-3 text-small font-medium max-md:h-[44px] max-md:px-4"
        :class="chosen === c.id ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
        @click="section = { ...section, [mode]: c.id }"
      >
        {{ c.label }}
      </button>
    </div>

    <p v-if="loadError" role="alert" class="notice notice-bad flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      Couldn't load the wardrobe.
      <button type="button" class="font-medium hover:underline max-md:min-h-[44px]" @click="loadWardrobe(true)">Try again</button>
    </p>
    <ul v-else-if="!catalog || skeleton" class="grid grid-cols-2 gap-x-3.5 gap-y-5 sm:grid-cols-4 lg:grid-cols-5" :class="{ invisible: !skeleton }" aria-label="Loading the wardrobe">
      <li v-for="i in 10" :key="i">
        <span class="bone block aspect-[4/5] rounded-md" />
        <span class="bone mt-2 block h-2.5 w-2/3 rounded" />
      </li>
    </ul>
    <EmptyState v-else-if="!sections.length && noneSaved" graphic="wardrobe" title="No saved outfits yet" text="Build an outfit once and reuse it in any image.">
      <button type="button" class="btn btn-secondary max-md:h-11" @click="mode = 'custom'">Custom outfit</button>
    </EmptyState>
    <EmptyState v-else-if="!sections.length" role="status" graphic="no-match" :title="nothing">
      <button type="button" class="btn btn-secondary max-md:h-11" @click="clearAll">Clear filters</button>
    </EmptyState>
    <div v-else class="flex flex-col gap-6">
      <section v-for="s in sections" :key="`${mode}-${s.id}`" :aria-label="s.label">
        <h3 v-if="!chosen" class="mb-2.5 text-small font-medium max-md:sr-only">{{ s.label }}</h3>
        <div class="grid grid-cols-2 gap-x-3.5 gap-y-5 sm:grid-cols-4 lg:grid-cols-5">
          <UploadTile v-if="uploadAt === s.id" @file="$emit('upload', $event)" />
          <WardrobeCard v-for="c in s.cards" :key="c.id" :name="c.name" :image="c.image" :icon="c.icon" :line="c.line" :picked="picked(c.id)" @pick="pick(c.id)" />
        </div>
      </section>
    </div>

    <Drawer :open="sheet" title="Filters" @close="sheet = false">
      <div class="-mx-5 -my-4 divide-y divide-line [&>*]:h-[52px] [&>*]:px-5">
        <Dropdown v-if="mode === 'custom'" v-model="aesthetic" :options="aesthetics" label="Aesthetic" label-at="row" />
        <Dropdown v-model="occasion[mode]" :options="occasions" label="Occasion" label-at="row" />
        <template v-if="mode === 'custom'">
          <Dropdown v-model="material" :options="materials" label="Material" label-at="row" />
          <Dropdown v-model="tag" :options="tags" label="Tags" label-at="row" />
        </template>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary flex-1" @click="clearFilters">Clear</button>
        <button type="button" class="btn btn-primary flex-1" @click="sheet = false">Show {{ count }} {{ mode === "custom" ? (count === 1 ? "piece" : "pieces") : count === 1 ? "outfit" : "outfits" }}</button>
      </template>
    </Drawer>
  </div>
</template>
