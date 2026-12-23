<script setup lang="ts">
import { ref, watch } from "vue";
import { aiImageUrl } from "../api";
import { fileToJpegBase64 } from "../lib/cropImage";
import type { ReferenceIds, ReferenceKind } from "../lib/referencePhotos";
import Icon from "./Icon.vue";

/** Your own clothes and background photo, sent with the prompt in place of an outfit or place pick (Figma 24d). */
const props = defineProps<{ photos: ReferenceIds; disabled?: boolean; save: (kind: ReferenceKind, jpeg: string) => Promise<void>; remove: (kind: ReferenceKind) => Promise<void> }>();
const KINDS = [
  { id: "clothes", label: "Clothes" },
  { id: "background", label: "Background" },
] as const;

const input = ref<HTMLInputElement | null>(null);
const picking = ref<ReferenceKind>("clothes");
const busy = ref<ReferenceKind | null>(null);
const error = ref<string | null>(null);
watch([() => props.photos.clothes, () => props.photos.background], () => (error.value = null));
function choose(kind: ReferenceKind) {
  picking.value = kind;
  input.value?.click();
}
async function run(kind: ReferenceKind, job: () => Promise<void>) {
  busy.value = kind;
  error.value = null;
  try {
    await job();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}
function add(file: File | undefined) {
  if (input.value) input.value.value = "";
  const kind = picking.value;
  if (file) void run(kind, async () => props.save(kind, await fileToJpegBase64(file, 1536)));
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2" role="group" aria-label="Clothes and background photos">
    <span class="label mb-0">Clothes and background <span class="font-normal text-fg-3">(optional)</span></span>
    <input ref="input" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabindex="-1" aria-hidden="true" @change="add(($event.target as HTMLInputElement).files?.[0])" />
    <div class="flex flex-wrap gap-4">
      <div v-for="k in KINDS" :key="k.id" class="flex flex-col gap-1">
        <div v-if="photos[k.id]" class="relative w-14">
          <img :src="aiImageUrl(photos[k.id]!)" :data-peek="aiImageUrl(photos[k.id]!)" :data-peek-label="k.label" :alt="`${k.label} photo`" class="aspect-[4/5] w-14 rounded-md bg-black object-cover" :class="{ 'opacity-50': busy === k.id }" />
          <button
            type="button"
            class="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border border-line-strong bg-raised text-fg-2 hover:bg-hover hover:text-fg max-md:size-7 max-md:before:absolute max-md:before:-inset-[11px] max-md:before:content-['']"
            :aria-label="`Remove ${k.label.toLowerCase()} photo`"
            :disabled="!!busy || disabled"
            @click="run(k.id, () => remove(k.id))"
          >
            <Icon name="x" :size="12" />
          </button>
        </div>
        <button
          v-else
          type="button"
          class="grid aspect-[4/5] w-14 place-items-center rounded-md border border-dashed border-line-strong text-fg-2 hover:text-fg"
          :class="{ 'opacity-50': busy === k.id }"
          :disabled="!!busy || disabled"
          :aria-label="`Add ${k.label.toLowerCase()} photo`"
          @click="choose(k.id)"
        >
          <span aria-hidden="true" class="text-section leading-none">+</span>
        </button>
        <span class="text-cap font-medium" :class="photos[k.id] ? 'text-fg' : 'text-fg-3'">{{ k.label }}</span>
        <span v-if="busy === k.id" role="status" class="text-cap text-fg-3">Saving…</span>
        <button v-else-if="photos[k.id]" type="button" class="self-start text-cap font-medium text-accent hover:underline max-md:h-[44px]" :disabled="!!busy || disabled" @click="choose(k.id)">Replace</button>
      </div>
    </div>
    <p v-if="error" role="alert" class="text-small text-bad">{{ error }}</p>
  </div>
</template>
