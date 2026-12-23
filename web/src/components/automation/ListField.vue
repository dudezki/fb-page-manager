<script setup lang="ts">
import { ref, watch } from "vue";

/** A short list typed as text: one item per line. */
const items = defineModel<string[]>({ required: true });
const props = defineProps<{ label: string; hint?: string; max: number; itemMax: number; rows?: number }>();
const read = (t: string) => [...new Set(t.split("\n").map((x) => x.trim().slice(0, props.itemMax)).filter(Boolean))].slice(0, props.max);
const text = ref(items.value.join("\n"));
watch(items, (v) => {
  if (JSON.stringify(read(text.value)) !== JSON.stringify(v)) text.value = v.join("\n"); // changed from outside
});
</script>

<template>
  <label class="block">
    <span class="label">{{ label }}</span>
    <textarea v-model="text" class="field leading-relaxed" :rows="rows ?? 5" @input="items = read(text)" @blur="text = items.join('\n')" />
    <span v-if="hint" class="mt-1 block text-cap text-fg-3">{{ hint }}</span>
  </label>
</template>
