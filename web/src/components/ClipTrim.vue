<script setup lang="ts">
import { computed, ref } from "vue";
import { duration } from "../format";

/**
 * The part of a clip to keep (Figma 30d). Drag either end to change the length, or the kept part to move it.
 * Each end is a slider: arrow keys move it 0.1 s, Shift+arrow 1 s. Lengths stay between `min` and `max` seconds.
 */
const props = defineProps<{
  clipSec: number;
  min: number;
  max: number;
  frames: string[];
  disabled?: boolean;
}>();
const start = defineModel<number>("start", { required: true });
const end = defineModel<number>("end", { required: true });

const track = ref<HTMLElement | null>(null);
const pct = (s: number) => `${(s / props.clipSec) * 100}%`;
const round = (s: number) => Math.round(s * 10) / 10;
const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

function setStart(s: number) {
  start.value = round(
    clamp(s, Math.max(0, end.value - props.max), end.value - props.min),
  );
}
function setEnd(e: number) {
  end.value = round(
    clamp(
      e,
      start.value + props.min,
      Math.min(props.clipSec, start.value + props.max),
    ),
  );
}
function move(s: number) {
  const len = end.value - start.value;
  const ns = round(clamp(s, 0, props.clipSec - len));
  start.value = ns;
  end.value = round(ns + len);
}

type Grab = { kind: "start" | "end" | "move"; offset: number };
let grab: Grab | null = null;
const secAt = (clientX: number) => {
  const r = track.value!.getBoundingClientRect();
  return ((clientX - r.left) / r.width) * props.clipSec;
};
function down(kind: Grab["kind"], e: PointerEvent) {
  if (props.disabled) return;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  grab = { kind, offset: kind === "move" ? secAt(e.clientX) - start.value : 0 };
  e.preventDefault();
}
function drag(e: PointerEvent) {
  if (!grab) return;
  const t = secAt(e.clientX);
  if (grab.kind === "start") setStart(t);
  else if (grab.kind === "end") setEnd(t);
  else move(t - grab.offset);
}
const up = () => (grab = null);

function key(which: "start" | "end", e: KeyboardEvent) {
  const step = e.shiftKey ? 1 : 0.1;
  const d =
    e.key === "ArrowLeft" || e.key === "ArrowDown"
      ? -step
      : e.key === "ArrowRight" || e.key === "ArrowUp"
        ? step
        : 0;
  if (!d) return;
  e.preventDefault();
  if (which === "start") setStart(start.value + d);
  else setEnd(end.value + d);
}

const clock = (s: number) => {
  const t = Math.floor(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
const lengthText = computed(
  () => `${(end.value - start.value).toFixed(1).replace(/\.0$/, "")} s`,
);
</script>

<template>
  <div class="mt-4">
    <div
      ref="track"
      class="relative h-11 touch-none select-none overflow-hidden rounded-md bg-raised max-md:h-[52px]"
      :class="disabled ? 'opacity-60' : ''"
      @pointermove="drag"
      @pointerup="up"
      @pointercancel="up"
    >
      <div
        v-if="frames.length"
        class="absolute inset-0 flex"
        aria-hidden="true"
      >
        <img
          v-for="(f, i) in frames"
          :key="i"
          :src="f"
          alt=""
          class="h-full min-w-0 flex-1 object-cover"
        />
      </div>
      <div
        class="absolute inset-y-0 left-0 bg-black/55"
        :style="{ width: pct(start) }"
        aria-hidden="true"
      />
      <div
        class="absolute inset-y-0 right-0 bg-black/55"
        :style="{ width: pct(clipSec - end) }"
        aria-hidden="true"
      />
      <!-- The kept part: drag to move it. -->
      <div
        class="absolute inset-y-0 rounded-md border-2 border-accent"
        :class="disabled ? '' : 'cursor-grab active:cursor-grabbing'"
        :style="{ left: pct(start), width: pct(end - start) }"
        aria-hidden="true"
        @pointerdown="down('move', $event)"
      />
      <button
        v-for="h in ['start', 'end'] as const"
        :key="h"
        type="button"
        role="slider"
        :disabled="disabled"
        :aria-label="
          h === 'start' ? 'Start of the kept part' : 'End of the kept part'
        "
        :aria-valuemin="0"
        :aria-valuemax="clipSec"
        :aria-valuenow="h === 'start' ? start : end"
        :aria-valuetext="`${duration(h === 'start' ? start : end)}, keeps ${lengthText}`"
        class="absolute inset-y-0 grid w-2.5 cursor-ew-resize place-items-center rounded bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent max-md:w-4"
        :class="h === 'start' ? '' : '-translate-x-full'"
        :style="{ left: pct(h === 'start' ? start : end) }"
        @pointerdown="down(h, $event)"
        @keydown="key(h, $event)"
      >
        <span class="h-2/5 w-0.5 rounded bg-accent-on" aria-hidden="true" />
      </button>
    </div>
    <div
      class="tnum mt-1.5 flex justify-between text-cap text-fg-3"
      aria-hidden="true"
    >
      <span>0:00</span><span>{{ clock(clipSec) }}</span>
    </div>
  </div>
</template>
