<script setup lang="ts">
import { ref } from "vue";

/** Stills along the video, with a handle on the chosen moment. Arrow keys move it 0.1 s, Shift+arrow 1 s. */
const props = defineProps<{ duration: number; stills: string[]; count: number; disabled?: boolean }>();
const time = defineModel<number>({ required: true });

const track = ref<HTMLElement | null>(null);
const handle = ref<HTMLElement | null>(null);
let dragging = false;
const set = (s: number) => (time.value = Math.round(Math.min(Math.max(s, 0), props.duration) * 10) / 10);
function at(e: PointerEvent) {
  const r = track.value!.getBoundingClientRect();
  set(((e.clientX - r.left) / r.width) * props.duration);
}
function down(e: PointerEvent) {
  if (props.disabled || e.button !== 0) return;
  dragging = true;
  track.value!.setPointerCapture(e.pointerId);
  handle.value?.focus({ preventScroll: true });
  e.preventDefault();
  at(e);
}
function move(e: PointerEvent) {
  if (!e.buttons) dragging = false;
  if (dragging) at(e);
}
const up = () => (dragging = false);

function key(e: KeyboardEvent) {
  const step = e.shiftKey ? 1 : 0.1;
  const to: Record<string, number> = {
    ArrowLeft: time.value - step,
    ArrowDown: time.value - step,
    ArrowRight: time.value + step,
    ArrowUp: time.value + step,
    Home: 0,
    End: props.duration,
  };
  if (!(e.key in to)) return;
  e.preventDefault();
  set(to[e.key]!);
}
const spoken = () => `${Math.floor(time.value / 60)} min ${(time.value % 60).toFixed(1)} s`;
</script>

<template>
  <div
    ref="track"
    class="relative h-[48px] w-full touch-none select-none"
    :class="disabled ? 'opacity-60' : 'cursor-ew-resize'"
    @pointerdown="down"
    @pointermove="move"
    @pointerup="up"
    @pointercancel="up"
  >
    <div class="flex size-full overflow-hidden rounded-sm bg-app" aria-hidden="true">
      <span v-for="i in count" :key="i" class="h-full min-w-0 flex-1">
        <img v-if="stills[i - 1]" :src="stills[i - 1]" alt="" draggable="false" class="size-full object-cover" />
        <span v-else class="bone block size-full" />
      </span>
    </div>
    <button
      ref="handle"
      type="button"
      role="slider"
      aria-label="Moment in the video"
      :aria-valuemin="0"
      :aria-valuemax="duration"
      :aria-valuenow="time"
      :aria-valuetext="spoken()"
      :disabled="disabled"
      class="absolute inset-y-0 w-1 -translate-x-1/2 cursor-ew-resize rounded-sm bg-accent shadow-[0_0_0_2px_var(--color-app)]"
      :style="{ left: `${(time / duration) * 100}%` }"
      @keydown="key"
    />
  </div>
</template>
