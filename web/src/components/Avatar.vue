<script setup lang="ts">
import { computed, ref, watch } from "vue";

/** Round picture for a Page or person; falls back to initials when there is no picture or it fails to load. */
const props = defineProps<{ name: string; src?: string | null; size?: number }>();

const failed = ref(false);
watch(
  () => props.src,
  () => (failed.value = false),
);

const initials = computed(
  () =>
    props.name
      .split(/[\s@._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?",
);
const px = computed(() => `${props.size ?? 32}px`);
</script>

<template>
  <img
    v-if="src && !failed"
    :src="src"
    alt=""
    class="shrink-0 rounded-full object-cover outline-1 -outline-offset-1 outline-white/10"
    :style="{ width: px, height: px }"
    @error="failed = true"
  />
  <span
    v-else
    aria-hidden="true"
    class="grid shrink-0 place-items-center rounded-full bg-accent-soft text-cap font-medium text-accent"
    :style="{ width: px, height: px }"
    >{{ initials }}</span
  >
</template>
