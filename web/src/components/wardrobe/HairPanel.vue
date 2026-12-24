<script setup lang="ts">
import { computed } from "vue";
import type { HairDraft } from "../../composables/useHairDraft";
import { useWardrobe } from "../../lib/wardrobe";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";
import ColourDots from "./ColourDots.vue";
import OwnActions from "./OwnActions.vue";
import HairNotes, { type HairNote } from "./HairNotes.vue";

/** The picked hairstyle, its colour and bangs, and the exact text it adds (Figma 44 A, F). `sheet`: its own screen on a phone. */
const props = defineProps<{ draft: HairDraft; notes: HairNote[]; own: string; sheet?: boolean }>();
defineEmits<{ edit: []; remove: [] }>();
const { style, colour, bangs, preview, previewError, previewing } = props.draft;
const { catalog } = useWardrobe();
const bangsOptions = computed(() => [{ value: "", label: "As in the style" }, ...(catalog.value?.hairBangs.map((b) => ({ value: b.id, label: b.label })) ?? [])]);
const bangsPick = computed({ get: () => bangs.value ?? "", set: (v: string) => (bangs.value = v || null) });
</script>

<template>
  <div class="pb-5" :class="{ '-mx-5 -my-4 pt-4': sheet }">
    <header v-if="!sheet" class="flex min-h-[52px] items-center justify-between gap-3 border-b border-line px-5">
      <h3 class="truncate text-section font-semibold">{{ style?.name ?? "Hairstyle" }}</h3>
      <button v-if="style" type="button" class="shrink-0 text-small font-medium text-accent hover:underline" @click="draft.clear()">Clear</button>
    </header>
    <p v-if="!style" class="px-5 py-5 text-small text-fg-2">Pick a hairstyle to see its prompt.</p>
    <div v-else class="space-y-4 px-5" :class="{ 'pt-4': !sheet }">
      <HairNotes v-if="notes.length" :notes="notes" />
      <div class="flex gap-3.5">
        <span class="relative grid aspect-[4/5] shrink-0 place-items-center overflow-hidden rounded-md bg-hover/60 text-fg-3" :class="sheet ? 'w-[120px]' : 'w-[200px]'" aria-hidden="true">
          <Icon name="hair" :size="56" />
          <img v-if="style.image" :key="style.image" :src="style.image" alt="" class="absolute inset-0 size-full object-cover" @error="($event.target as HTMLImageElement).style.display = 'none'" />
        </span>
        <p v-if="sheet" class="min-w-0 text-small text-fg-2">{{ style.prompt }}</p>
      </div>
      <ColourDots v-if="draft.takes('colour')" v-model="colour" :colours="catalog?.hairColours ?? []" label="Colour" :none="own" />
      <div v-if="draft.takes('bangs')" class="flex items-center justify-between gap-4">
        <span class="text-body font-medium">Bangs</span>
        <Dropdown v-model="bangsPick" :options="bangsOptions" label="Bangs" />
      </div>
      <section aria-label="Prompt">
        <h4 class="mb-2 text-body font-medium">Prompt</h4>
        <p v-if="previewError" role="alert" class="notice notice-bad flex flex-wrap items-center justify-between gap-x-4">
          {{ previewError.text }}
          <button v-if="previewError.retry" type="button" class="font-medium hover:underline max-md:min-h-[44px]" @click="draft.loadPreview()">Try again</button>
        </p>
        <div v-else class="space-y-2 rounded-md bg-app p-3 text-cap leading-normal" :aria-busy="previewing">
          <template v-if="preview">
            <p class="wrap-anywhere">Hair: {{ preview.line }}</p>
            <p v-if="preview.keep" class="text-fg-3">{{ preview.keep }}</p>
          </template>
          <template v-else>
            <span v-for="w in ['w-full', 'w-11/12', 'w-2/3']" :key="w" class="bone block h-2.5 rounded" :class="w" />
          </template>
        </div>
        <OwnActions v-if="style.own && !style.archived" class="mt-3" @edit="$emit('edit')" @remove="$emit('remove')" />
      </section>
    </div>
  </div>
</template>
