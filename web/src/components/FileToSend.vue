<script setup lang="ts">
import { ref, useId } from "vue";
import type { FileToSend } from "../composables/useFileToSend";
import Icon from "./Icon.vue";

/** The choice between Facebook's copy and the original uploaded again, for a video whose original isn't kept any more. */
defineProps<{ files: FileToSend }>();
const id = useId();
const picker = ref<HTMLInputElement | null>(null);
function picked(files: FileToSend, e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (f) void files.choose(f);
}
const OPTIONS = [
  { value: "facebook", label: "Facebook's copy", hint: "Already compressed, so it can look softer." },
  { value: "upload", label: "Upload the original", hint: "Best quality, if you still have the file." },
] as const;
</script>

<template>
  <fieldset v-if="files.facebook" class="min-w-0">
    <legend class="label">File to send</legend>
    <label v-for="o in OPTIONS" :key="o.value" class="flex cursor-pointer gap-2 py-1 text-small max-md:min-h-[44px] max-md:text-body">
      <input type="radio" :checked="files.wanted === o.value" :name="`${id}-file`" :value="o.value" class="mt-1 self-start accent-[var(--color-accent)]" @change="files.wanted = o.value" />
      <span>{{ o.label }}<span class="block text-cap text-fg-3">{{ o.hint }}</span></span>
    </label>
  </fieldset>
  <div v-if="files.source === 'upload' && files.facebook !== undefined" :class="files.facebook === null && !files.file && 'notice notice-warn'">
    <p v-if="files.facebook === null && !files.file" class="mb-2">Facebook doesn't offer this video's file. Choose the original to continue.</p>
    <div v-if="files.file" class="grid grid-cols-[minmax(0,1fr)] gap-1.5 text-small">
      <p class="flex items-center gap-2">
        <Icon name="film" class="shrink-0 text-fg-3" /><span class="min-w-0 flex-1 truncate">{{ files.file.name }}</span>
        <span v-if="!files.file.error" class="tnum shrink-0 text-fg-2">{{ files.file.done ? "Uploaded" : `${Math.floor(files.file.progress)}%` }}</span>
        <button type="button" class="btn btn-ghost size-8 shrink-0 p-0 max-md:size-[44px]" aria-label="Remove the file" @click="files.drop()"><Icon name="x" /></button>
      </p>
      <span v-if="!files.file.done && !files.file.error" class="block h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="Uploading the original" :aria-valuenow="Math.round(files.file.progress)" aria-valuemin="0" aria-valuemax="100">
        <span class="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" :style="{ width: `${files.file.progress}%` }" />
      </span>
      <p v-if="files.file.error" role="alert" class="text-bad">{{ files.file.error }}</p>
    </div>
    <button v-if="!files.file || files.file.error" type="button" class="btn btn-secondary max-md:min-h-[44px]" :class="files.file && 'mt-2'" @click="picker?.click()"><Icon name="upload" /> Choose the original</button>
    <input ref="picker" type="file" accept="video/mp4,.mp4" class="hidden" @change="picked(files, $event)" />
  </div>
</template>
