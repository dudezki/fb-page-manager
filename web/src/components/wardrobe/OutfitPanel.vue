<script setup lang="ts">
import { computed, ref } from "vue";
import type { OutfitColour } from "../../api";
import type { OutfitDraft } from "../../composables/useOutfitDraft";
import { itemIcon, layerOf, listNames, suits, useWardrobe } from "../../lib/wardrobe";
import type { OutfitPiece, WardrobeItem } from "../../lib/wardrobeApi";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";
import ColourDots from "./ColourDots.vue";
import OutfitNotice from "./OutfitNotice.vue";
import OwnActions from "./OwnActions.vue";

/** The outfit being put together and the exact text it adds to the prompt (Figma 43 A, E, H). `sheet`: its own screen on a phone. */
const props = defineProps<{ draft: OutfitDraft; colours: OutfitColour[]; sheet?: boolean }>();
defineEmits<{ edit: []; remove: [] }>();
const { mode, outfit, colour, presetOccasion, custom, customOccasion, openPiece, preview, previewError, previewing } = props.draft;
const { catalog, items, outfits, attributes } = useWardrobe();

const whole = computed(() => outfits.value.get(outfit.value ?? "") ?? null);
const hasOutfit = computed(() => (mode.value === "custom" ? custom.value.pieces.length > 0 : !!whole.value));

const KINDS = ["fit", "material", "pattern"] as const;
const KIND_LABEL = { fit: "Fit", material: "Material", pattern: "Pattern" };
const order = computed(() => new Map(catalog.value?.categories.map((c, i) => [c.id, i]) ?? []));
const rows = computed(() =>
  custom.value.pieces
    .flatMap((piece) => {
      const item = items.value.get(piece.id);
      return item ? [{ piece, item }] : [];
    })
    .sort((a, b) => (order.value.get(a.item.category) ?? 0) - (order.value.get(b.item.category) ?? 0)),
);
const accessories = computed(() => rows.value.filter((r) => r.item.category === "accessories").length);
/** On a phone the accessories, occasion and layering fold away under one line. */
const more = ref(false);
const shownRows = computed(() => (props.sheet && !more.value ? rows.value.filter((r) => r.item.category !== "accessories" || r.piece.id === openPiece.value) : rows.value));
const moreLabel = computed(() => (accessories.value ? `${accessories.value} ${accessories.value === 1 ? "accessory" : "accessories"}, occasion, layering` : "Occasion, layering"));

const colourOf = (id?: string | null) => props.colours.find((c) => c.id === id);
const subline = (p: OutfitPiece) =>
  [colourOf(p.colour)?.label ?? "As described", ...KINDS.map((k) => attributes.value.get(p[k] ?? "")?.label), layerOf(p.id, custom.value, items.value)].filter(Boolean).join(" · ");
function optionsOf(item: WardrobeItem, piece: OutfitPiece) {
  return KINDS.map((k) => ({
    kind: k,
    options: catalog.value?.attributes.filter((a) => a.kind === k && suits(item, a) && (!a.archived || a.id === piece[k])).map((a) => ({ value: a.id, label: a.label })) ?? [],
  }))
    .filter((x) => x.options.length)
    .map((x) => ({ ...x, options: [{ value: "", label: "As is" }, ...x.options] }));
}
const occasions = computed(() => [{ value: "", label: "Any" }, ...(catalog.value?.attributes.filter((a) => a.kind === "occasion" && (!a.archived || a.id === occasion.value)).map((a) => ({ value: a.id, label: a.label })) ?? [])]);
const occasion = computed({
  get: () => (mode.value === "custom" ? customOccasion.value : presetOccasion.value) ?? "",
  set: (v: string) => ((mode.value === "custom" ? customOccasion : presetOccasion).value = v || null),
});

const archivedPieces = computed(() => (mode.value === "custom" ? rows.value.filter((r) => r.item.archived).map((r) => r.item) : whole.value?.archived ? [whole.value] : []));
const removeArchived = (id: string) => (mode.value === "custom" ? props.draft.removePiece(id) : props.draft.clear());
const savedPieces = computed(() => listNames(whole.value?.custom?.pieces.flatMap((p) => items.value.get(p.id)?.name ?? []) ?? []));

const pad = "px-5";
const link = "shrink-0 text-small font-medium text-accent hover:underline max-md:min-h-[44px] max-md:min-w-[44px]";
</script>

<template>
  <div class="pb-5" :class="{ '-mx-5 -my-4': sheet }">
    <header v-if="!sheet" class="flex min-h-[52px] items-center justify-between gap-3 border-b border-line" :class="pad">
      <h3 class="truncate text-section font-semibold">{{ mode === "custom" ? "Your outfit" : (whole?.name ?? "Outfit") }}</h3>
      <button v-if="hasOutfit" type="button" :class="link" @click="draft.clear()">Clear</button>
    </header>

    <OutfitNotice v-if="mode === 'custom'" :draft="draft" :class="draft.notice.value ? 'px-5 pt-3 pb-1' : ''" />
    <div v-for="a in archivedPieces" :key="a.id" class="pt-3" :class="pad">
      <p class="flex items-center justify-between gap-x-4 rounded-md border border-line-strong px-3.5 py-2.5 text-small max-md:py-0.5">
        <span class="py-2 md:py-0">{{ a.name }} is archived. This draft still uses it.</span>
        <button type="button" :class="link" @click="removeArchived(a.id)">Remove</button>
      </p>
    </div>

    <p v-if="!hasOutfit" class="py-5 text-small text-fg-2" :class="pad">{{ mode === "custom" ? "Pick a piece to start your outfit." : "Pick an outfit to see its prompt." }}</p>

    <template v-else>
      <ul v-if="mode === 'custom'" class="divide-y divide-line border-b border-line">
        <li v-for="{ piece, item } in shownRows" :key="piece.id" :class="pad">
          <div class="flex min-h-[61px] items-center gap-3">
            <component
              :is="item.canChange.length ? 'button' : 'div'"
              :type="item.canChange.length ? 'button' : undefined"
              :aria-expanded="item.canChange.length ? openPiece === piece.id : undefined"
              class="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
              @click="item.canChange.length && (openPiece = openPiece === piece.id ? null : piece.id)"
            >
              <span class="relative grid h-[45px] w-9 shrink-0 place-items-center overflow-hidden rounded bg-hover/60 text-fg-3" aria-hidden="true">
                <img v-if="item.image" :src="item.image" alt="" class="absolute inset-0 size-full object-cover" />
                <Icon v-else :name="itemIcon(item)" :size="16" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-body font-medium">{{ item.name }}</span>
                <span class="block truncate text-cap text-fg-3">{{ subline(piece) }}</span>
              </span>
              <span v-if="colourOf(piece.colour)" class="size-4 shrink-0 rounded-full border border-line-strong" :style="{ background: colourOf(piece.colour)!.hex }" aria-hidden="true" />
            </component>
            <button type="button" class="-mr-2 grid size-8 shrink-0 place-items-center rounded text-fg-3 hover:text-fg max-md:size-[44px]" :aria-label="`Remove ${item.name}`" @click="draft.removePiece(piece.id)">
              <Icon name="x" :size="14" />
            </button>
          </div>
          <div v-if="openPiece === piece.id" class="fade-in space-y-3 pb-3.5">
            <ColourDots v-if="item.canChange.includes('colour')" :model-value="piece.colour ?? null" :colours="colours" label="Colour" @update:model-value="draft.change(piece.id, { colour: $event })" />
            <div v-if="optionsOf(item, piece).length" class="flex rounded-md border border-line-strong max-md:flex-col max-md:divide-y md:divide-x md:[&>*]:flex-1 md:[&>*]:basis-0 divide-line-strong">
              <Dropdown
                v-for="o in optionsOf(item, piece)"
                :key="o.kind"
                :model-value="piece[o.kind] ?? ''"
                :options="o.options"
                :label="KIND_LABEL[o.kind]"
                :label-at="sheet ? 'row' : 'above'"
                grouped
                @update:model-value="draft.change(piece.id, { [o.kind]: $event || null })"
              />
            </div>
          </div>
        </li>
      </ul>
      <template v-else>
        <div v-if="whole?.custom" class="flex items-center justify-between gap-4 border-b border-line py-3.5 text-small" :class="pad">
          <span class="min-w-0 text-fg-2">{{ savedPieces }}</span>
          <button type="button" :class="link" @click="draft.editSaved()">Edit pieces</button>
        </div>
        <div v-else class="border-b border-line py-3.5" :class="pad"><ColourDots v-model="colour" :colours="colours" label="Main colour" /></div>
      </template>

      <button v-if="sheet && mode === 'custom'" type="button" class="flex min-h-[52px] w-full items-center justify-between gap-3 border-b border-line text-left text-small text-fg-2" :class="pad" :aria-expanded="more" @click="more = !more">
        {{ moreLabel }}
        <Icon name="chevron-down" :size="14" class="text-fg-3" :class="{ 'rotate-180': more }" />
      </button>
      <template v-if="!sheet || mode === 'preset' || more">
        <div class="flex min-h-[61px] items-center justify-between gap-4 border-b border-line" :class="pad">
          <span class="text-body font-medium">Occasion</span>
          <Dropdown v-model="occasion" :options="occasions" label="Occasion" />
        </div>
        <button
          v-if="mode === 'custom'"
          type="button"
          role="switch"
          :aria-checked="custom.layered"
          class="flex min-h-[61px] w-full items-center justify-between gap-4 border-b border-line text-left"
          :class="pad"
          @click="draft.layer(!custom.layered)"
        >
          <span>
            <span class="block text-body font-medium">Layer on purpose</span>
            <span class="block text-cap text-fg-3">Lets a dress go with a top or bottom</span>
          </span>
          <span class="relative h-5 w-9 shrink-0 rounded-full transition-colors duration-150 motion-reduce:transition-none" :class="custom.layered ? 'bg-accent' : 'bg-line-strong'" aria-hidden="true">
            <span class="absolute top-0.5 left-0.5 size-4 rounded-full bg-white transition-transform duration-150 motion-reduce:transition-none" :class="{ 'translate-x-4': custom.layered }" />
          </span>
        </button>
      </template>

      <section class="pt-4" :class="pad" aria-label="Prompt">
        <h4 class="mb-2 text-body font-medium">Prompt</h4>
        <p v-if="previewError" role="alert" class="notice notice-bad flex flex-wrap items-center justify-between gap-x-4">
          {{ previewError.text }}
          <button v-if="previewError.retry" type="button" class="font-medium hover:underline max-md:min-h-[44px]" @click="draft.loadPreview()">Try again</button>
        </p>
        <div v-else class="space-y-2 rounded-md bg-app p-3 text-cap leading-normal" :aria-busy="previewing">
          <template v-if="preview">
            <p class="wrap-anywhere">Outfit: {{ preview.line }}</p>
            <p class="text-fg-3">{{ preview.keep }}</p>
          </template>
          <p v-else-if="!previewing" class="text-fg-3">Nothing to add. The hairstyle already includes a clip.</p>
          <template v-else>
            <span v-for="w in ['w-full', 'w-11/12', 'w-2/3']" :key="w" class="bone block h-2.5 rounded" :class="w" />
          </template>
        </div>
        <OwnActions v-if="mode === 'preset' && whole?.own && !whole.archived" class="mt-3" @edit="$emit('edit')" @remove="$emit('remove')" />
      </section>
    </template>
  </div>
</template>
