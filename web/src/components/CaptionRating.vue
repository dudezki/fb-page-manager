<script setup lang="ts">
import { ref, watch } from "vue";
import { api, type AiRequestRef } from "../api";
import StarRating from "./StarRating.vue";

/** Stars for the caption the AI just wrote. They average per model in the text model picker. */
const props = defineProps<{ request: AiRequestRef }>();
const rating = ref<number | null>(null);
const failed = ref(false);
watch(
  () => props.request.id,
  () => {
    rating.value = null;
    failed.value = false;
  },
);

async function rate(value: number | null) {
  const { id } = props.request;
  const before = rating.value;
  rating.value = value;
  failed.value = false;
  try {
    await api.rateCaption(id, value);
  } catch {
    if (props.request.id !== id) return;
    rating.value = before;
    failed.value = true;
  }
}
</script>

<template>
  <div class="flex flex-wrap items-center justify-between gap-x-3">
    <span class="min-w-0 truncate text-cap text-fg-3">{{ request.model.split("/").pop() }}</span>
    <span class="flex items-center gap-2">
      <span v-if="failed" role="alert" class="text-cap text-bad">Couldn't save your rating.</span>
      <StarRating :model-value="rating" label="Rate this caption" class="max-md:[&_button]:size-[44px]" @update:model-value="rate" />
    </span>
  </div>
</template>
