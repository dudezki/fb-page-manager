<script setup lang="ts">
import { ref } from "vue";
import Icon from "../Icon.vue";

/** First in every Photo setup list: make an entry from your own photo (Figma 81 A, D). */
defineProps<{ disabled?: boolean }>();
const emit = defineEmits<{ file: [file: File] }>();
const input = ref<HTMLInputElement | null>(null);
function chosen(e: Event) {
  const el = e.target as HTMLInputElement;
  const file = el.files?.[0];
  el.value = "";
  if (file) emit("file", file);
}
</script>

<template>
  <div class="min-w-0">
    <input ref="input" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabindex="-1" aria-hidden="true" @change="chosen" />
    <button
      type="button"
      class="grid aspect-[4/5] w-full place-content-center justify-items-center gap-2 rounded-md border border-dashed border-line-strong px-2 text-center text-small font-medium hover:border-fg-3 hover:bg-hover/40 disabled:opacity-50"
      :disabled="disabled"
      @click="input?.click()"
    >
      <Icon name="upload" :size="20" />
      Upload a photo
    </button>
    <p class="mt-1.5 text-cap text-fg-3">AI writes the prompt</p>
  </div>
</template>
