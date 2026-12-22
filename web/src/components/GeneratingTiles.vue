<script setup lang="ts">
import { computed } from "vue";
import AiStatus from "./AiStatus.vue";

/**
 * AI-at-work overlay for the artwork preview. The tiles are cut from `src` (the current draft or
 * the video's thumbnail) so the ripple carries that art's own colours; with no image they fall
 * back to an accent checkerboard. When `revealing` turns on, the tiles shrink away from the centre
 * outward and expose the new artwork underneath. Reduced motion: no ripple, instant reveal.
 */
const props = withDefaults(defineProps<{ vertical?: boolean; src?: string; revealing?: boolean; steps?: string[]; grid?: [number, number] }>(), {
  steps: () => ["Writing the art prompt…", "Painting the artwork…"],
});

// Mounted when the painting starts, so the chip's timer counts from here.
const startedAt = Date.now();

// `grid` ([columns, rows]) fits the tiles to any aspect; otherwise the artwork's two shapes.
const cols = computed(() => props.grid?.[0] ?? (props.vertical ? 6 : 12));
const rows = computed(() => props.grid?.[1] ?? (props.vertical ? 9 : 8));

const tiles = computed(() => {
  const out: { key: number; wait: string; out: string; alt: boolean; pos: string }[] = [];
  const cx = (cols.value - 1) / 2;
  const cy = (rows.value - 1) / 2;
  for (let r = 0; r < rows.value; r++)
    for (let c = 0; c < cols.value; c++) {
      const d = Math.hypot(c - cx, r - cy);
      out.push({
        key: r * cols.value + c,
        wait: `${(d * 0.12).toFixed(2)}s`,
        out: `${(d * 0.05).toFixed(2)}s`,
        alt: (r + c) % 2 === 0,
        pos: `${(c / (cols.value - 1)) * 100}% ${(r / (rows.value - 1)) * 100}%`,
      });
    }
  return out;
});

const tileStyle = (t: (typeof tiles.value)[number]) => ({
  animationDelay: props.revealing ? t.out : t.wait,
  ...(props.src
    ? { backgroundImage: `url("${props.src}")`, backgroundSize: `${cols.value * 100}% ${rows.value * 100}%`, backgroundPosition: t.pos }
    : {}),
});
</script>

<template>
  <div
    class="absolute inset-0 overflow-hidden transition-colors duration-300"
    :class="revealing ? 'bg-transparent' : 'bg-black'"
    role="status"
    aria-live="polite"
  >
    <div class="grid size-full gap-[2px] p-[2px]" :style="{ gridTemplateColumns: `repeat(${cols}, 1fr)` }" aria-hidden="true">
      <span
        v-for="t in tiles"
        :key="t.key"
        class="rounded-[3px]"
        :class="[revealing ? 'tile-out' : 'tile', src ? 'tile-img' : t.alt ? 'tile-a' : 'tile-b']"
        :style="tileStyle(t)"
      />
    </div>
    <div v-if="!revealing" class="absolute inset-0 grid place-items-center p-2">
      <!-- A dark backing keeps the line readable over the tiles. -->
      <AiStatus state="working" :steps="steps" :started-at="startedAt" class="max-w-full rounded-md bg-black/75 px-2.5 py-1" />
    </div>
    <span v-else class="sr-only">Artwork ready.</span>
  </div>
</template>

<style scoped>
.tile {
  animation: ripple 1.8s cubic-bezier(0.45, 0, 0.55, 1) infinite;
}
.tile-out {
  animation: out 0.55s cubic-bezier(0.4, 0, 1, 1) both;
}
.tile-img {
  filter: brightness(0.78) saturate(1.15);
}
/* Tinted with the AI-at-work pair, so the ripple reads as the same signature as the chip. */
.tile-a {
  background: color-mix(in oklab, var(--color-ai-1) 30%, transparent);
}
.tile-b {
  background: color-mix(in oklab, var(--color-ai-2) 22%, transparent);
}
@keyframes ripple {
  0%,
  100% {
    opacity: 0.3;
    transform: scale(0.84);
  }
  45% {
    opacity: 1;
    transform: scale(1);
  }
}
@keyframes out {
  from {
    opacity: 1;
    transform: scale(1);
  }
  to {
    opacity: 0;
    transform: scale(0.3);
  }
}
@media (prefers-reduced-motion: reduce) {
  .tile {
    animation: none;
    opacity: 0.7;
  }
  .tile-out {
    animation: none;
    opacity: 0;
  }
}
</style>
