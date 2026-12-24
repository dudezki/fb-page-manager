<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { ViewsDay } from "../../api";
import { dayOf } from "../../lib/thumbnailResults";

/** Views a day around a thumbnail change: the video as a line, what was expected as a dashed one (Figma 73 C). */
const props = defineProps<{ days: ViewsDay[]; changedAt: string }>();

const H = 150;
const [LEFT, TOP, BOTTOM] = [44, 18, 22];
const box = ref<HTMLElement | null>(null);
const width = ref(558);
let ro: ResizeObserver | undefined;
onMounted(() => {
  ro = new ResizeObserver((e) => e[0] && (width.value = Math.max(220, e[0].contentRect.width)));
  ro.observe(box.value!);
});
onBeforeUnmount(() => ro?.disconnect());

/** The time shown is always seven days on each side, so the line grows into it while the change is measured. */
const SPAN = 14;
const start = computed(() => Date.parse(props.changedAt) - 7 * 86_400_000);
const x = (day: number) => LEFT + (day / SPAN) * (width.value - LEFT - 4);
const at = (d: ViewsDay) => (Date.parse(d.from) - start.value) / 86_400_000 + 0.5; // the middle of its day
const step = computed(() => {
  const top = Math.max(1, ...props.days.flatMap((d) => [d.views ?? 0, d.expected ?? 0]));
  const raw = top / 3;
  const unit = 10 ** Math.floor(Math.log10(raw));
  return Math.max(1, ([1, 2, 2.5, 5, 10].find((m) => m * unit >= raw) ?? 10) * unit);
});
const y = (v: number) => TOP + (1 - v / (step.value * 3)) * (H - TOP - BOTTOM);
const ticks = computed(() => [0, 1, 2, 3].map((n) => n * step.value));
const short = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** A day with no saved views breaks the line instead of being guessed. */
const line = computed(() => {
  let pen = "M";
  return props.days
    .map((d) => {
      if (d.views === null) return (pen = "M"), "";
      const p = `${pen}${x(at(d)).toFixed(1)} ${y(d.views).toFixed(1)}`;
      pen = "L";
      return p;
    })
    .join("");
});
const expected = computed(() => {
  const e = props.days.filter((d) => d.expected !== null);
  return e.length ? { from: x(7), to: x(at(e.at(-1)!) + 0.5), y: y(e[0]!.expected!) } : null;
});

const over = ref<ViewsDay | null>(null);
function point(e: PointerEvent) {
  const px = e.clientX - (e.currentTarget as Element).getBoundingClientRect().left;
  const near = props.days.filter((d) => d.views !== null).sort((a, b) => Math.abs(x(at(a)) - px) - Math.abs(x(at(b)) - px))[0];
  over.value = near ?? null;
}
const whole = (n: number) => Math.round(n).toLocaleString();
</script>

<template>
  <figure>
    <figcaption class="flex flex-wrap items-center gap-x-5 gap-y-1">
      <span class="text-small font-semibold">Views by day</span>
      <span class="flex items-center gap-2 text-cap text-fg-2"><span class="h-0.5 w-4 bg-accent" aria-hidden="true" /> This video</span>
      <span v-if="expected" class="flex items-center gap-2 text-cap text-fg-2"><span class="w-4 border-t-2 border-dashed border-fg-2" aria-hidden="true" /> Expected</span>
    </figcaption>
    <div ref="box" class="relative mt-3" @pointermove="point" @pointerdown="point" @pointerleave="over = null">
      <svg :width="width" :height="H" class="block" aria-hidden="true">
        <g v-for="t in ticks" :key="t">
          <line :x1="LEFT" :x2="width - 4" :y1="y(t)" :y2="y(t)" class="stroke-line" />
          <text x="0" :y="y(t) + 4" class="tnum fill-fg-3 text-cap">{{ short.format(t) }}</text>
        </g>
        <line :x1="x(7)" :x2="x(7)" :y1="4" :y2="y(0)" class="stroke-line-strong" />
        <text :x="x(7) + 6" y="13" class="fill-fg-2 text-cap">New thumbnail</text>
        <line v-if="expected" :x1="expected.from" :x2="expected.to" :y1="expected.y" :y2="expected.y" class="stroke-fg-2" stroke-width="2" stroke-dasharray="4 4" />
        <path :d="line" fill="none" class="stroke-accent" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
        <g v-if="over">
          <line :x1="x(at(over))" :x2="x(at(over))" :y1="TOP" :y2="y(0)" class="stroke-fg-3" />
          <circle :cx="x(at(over))" :cy="y(over.views!)" r="4" class="fill-accent stroke-raised" stroke-width="2" />
        </g>
        <text :x="x(0)" :y="H - 4" class="tnum fill-fg-3 text-cap">{{ dayOf(new Date(start).toISOString()) }}</text>
        <text :x="x(7)" :y="H - 4" text-anchor="middle" class="tnum fill-fg-3 text-cap">{{ dayOf(changedAt) }}</text>
        <text :x="width - 4" :y="H - 4" text-anchor="end" class="tnum fill-fg-3 text-cap">{{ dayOf(new Date(start + 13 * 86_400_000).toISOString()) }}</text>
      </svg>
      <p
        v-if="over"
        class="tnum pointer-events-none absolute top-0 z-10 rounded-md border border-line-strong bg-app px-2.5 py-1.5 text-cap whitespace-nowrap text-fg-2"
        :style="x(at(over)) > width / 2 ? { right: `${width - x(at(over)) + 10}px` } : { left: `${x(at(over)) + 10}px` }"
        aria-hidden="true"
      >
        {{ dayOf(over.from) }} · <span class="font-medium text-fg">{{ whole(over.views!) }} views</span><template v-if="over.expected !== null"> · {{ whole(over.expected) }} expected</template>
      </p>
    </div>
    <table class="sr-only">
      <caption>Views by day</caption>
      <thead><tr><th>Day</th><th>Views</th><th>Expected</th></tr></thead>
      <tbody>
        <tr v-for="d in days" :key="d.from"><td>{{ dayOf(d.from) }}</td><td>{{ d.views === null ? "Not saved" : whole(d.views) }}</td><td>{{ d.expected === null ? "" : whole(d.expected) }}</td></tr>
      </tbody>
    </table>
  </figure>
</template>
