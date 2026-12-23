<script setup lang="ts">
/**
 * Maker's mark for an AI model, in the maker's own colours. The drawings are the static SVGs in
 * assets/model-logos (from the MIT-licensed LobeHub icon set; the marks belong to their owners and are used
 * only to name the model). Marks that are single-colour by design, such as OpenAI's and FLUX's, show in white.
 * Any other maker (models added later in Settings) gets a lettered badge instead.
 * `provider` is the AI Gateway owner, e.g. "google" or "bfl".
 */
import { computed } from "vue";

const props = defineProps<{ provider: string; size?: number; /** A circle, as on an Agent's card. */ round?: boolean }>();
const ALIAS: Record<string, string> = { google: "gemini", bfl: "flux", klingai: "kling" };
const LOGOS = Object.fromEntries(
  Object.entries(import.meta.glob<string>("../assets/model-logos/*.svg", { eager: true, query: "?url", import: "default" })).map(([path, url]) => [
    path.split("/").pop()!.replace(".svg", ""),
    url,
  ]),
);
const logo = computed(() => LOGOS[ALIAS[props.provider] ?? props.provider]);
const badge = computed(
  () =>
    props.provider
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 2)
      .toUpperCase() || "AI",
);
const px = computed(() => props.size ?? 32);
</script>

<template>
  <span
    class="inline-grid shrink-0 place-items-center ring-1"
    :class="round ? 'rounded-full bg-app ring-line-strong' : 'rounded-md bg-raised ring-line'"
    :style="{ width: `${px}px`, height: `${px}px` }"
    aria-hidden="true"
  >
    <img v-if="logo" :src="logo" alt="" :width="Math.round(px * 0.6)" :height="Math.round(px * 0.6)" draggable="false" />
    <span v-else class="text-[11px] font-bold tracking-wide text-fg">{{ badge }}</span>
  </span>
</template>
