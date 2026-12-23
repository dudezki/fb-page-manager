<script setup lang="ts">
import { ref, watch } from "vue";
import { useLiveStore } from "../stores/live";

/** How many are waiting, up to 99+. Swells once when the number goes up; goes grey while it may be old. */
const props = defineProps<{ n: number; label?: string }>();
const live = useLiveStore();
const fresh = ref(false);
watch(
  () => props.n,
  (n, before) => (fresh.value = n > before),
);
</script>

<template>
  <span class="count" :class="{ 'count-stale': live.staleSince, 'count-new': fresh }" @animationend="fresh = false">
    <span :aria-hidden="label ? true : undefined">{{ n > 99 ? "99+" : n }}</span>
    <span v-if="label" class="sr-only">{{ label }}</span>
  </span>
</template>
