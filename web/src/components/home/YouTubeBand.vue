<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import type { ListedPage } from "../../api";
import { duration, num, pct, shortDay } from "../../format";
import { youtubeApi, type ChannelNumbers } from "../../lib/youtubeApi";
import Icon from "../Icon.vue";
import YouTubeIcon from "../YouTubeIcon.vue";

/**
 * Home's second band, on a Page with a channel (Figma 89 E): the channel's numbers under the Page's. The figure
 * leads; what it counts sits below with its change. Subscribers and all-time views come with every connection; the
 * last 28 days and the daily chart need the analytics permission. While loading it holds the room the numbers take.
 * When YouTube gives the totals but not the 28 days, the totals stay and the last row says so (Figma 97).
 */
/** `still`: the skeleton of Home, which draws the band at its size and asks nothing. */
const props = defineProps<{ pageId: string; channel: NonNullable<ListedPage["youtube"]>; still?: boolean }>();

const data = ref<ChannelNumbers | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);
let asked = 0;
async function load() {
  const mine = ++asked;
  loading.value = true;
  error.value = null;
  try {
    const r = await youtubeApi.numbers(props.pageId);
    if (mine === asked) data.value = r;
  } catch (e) {
    if (mine === asked) error.value = e instanceof Error ? e.message : "Couldn’t load the channel’s numbers.";
  } finally {
    if (mine === asked) loading.value = false;
  }
}
watch(
  () => props.pageId,
  () => {
    data.value = null;
    if (!props.channel.needsReconnect && !props.still) void load();
  },
  { immediate: true },
);

const settingsTo = computed(() => ({ name: "settings-page", params: { pageId: props.pageId }, hash: "#youtube" }));
const lost = computed(() => props.channel.needsReconnect || !!data.value?.reconnect);
const days = computed(() => data.value?.last28 ?? null);
/** Whole hours once there is one; minutes below that. */
const watched = (minutes: number) => (minutes >= 60 ? `${num(Math.round(minutes / 60))} h` : `${Math.round(minutes)} min`);
const signed = (n: number) => (n ? `${n > 0 ? "+" : "−"}${num(Math.abs(n))}` : "");

const stats = computed(() => {
  const d = data.value;
  if (!d) return [];
  const moved = (c: number | null) => ({ change: pct(c === null ? null : c / 100) ?? "", up: (c ?? 0) >= 0 });
  const n = d.last28;
  const subscribers = { label: "Subscribers", value: num(d.subscribers), change: n ? signed(n.subscribers) : "", up: (n?.subscribers ?? 0) >= 0 };
  if (!n) return [subscribers, { label: "Views", value: num(d.totalViews), change: "", up: true }];
  return [
    subscribers,
    { label: "Views", value: num(n.views.value), ...moved(n.views.change) },
    { label: "Watch time", value: watched(n.watchMinutes.value), ...moved(n.watchMinutes.change) },
    { label: "Average view", value: duration(n.averageViewSec), change: "", up: true },
  ];
});
const bars = computed(() => {
  const pts = days.value?.series ?? [];
  const max = Math.max(1, ...pts.map((p) => p.value));
  return pts.map((p) => ({ ...p, h: Math.max(2, (p.value / max) * 100) }));
});
/** The 28 days end where YouTube's count ends, two or three days back: the heading says through when. */
const period = computed(() => (days.value ? `Last 28 days · to ${shortDay(days.value.series.at(-1)!.day)}` : data.value && !lost.value ? "All time" : ""));
/** The skeleton's shape: four figures and the chart where the channel gave analytics, two figures otherwise. */
const wide = computed(() => (data.value ? !!days.value : props.channel.analytics));
</script>

<template>
  <section aria-labelledby="yt-band-h" class="panel overflow-hidden" :aria-busy="!still && loading && !data">
    <div class="flex items-center gap-2 border-b border-line px-5 py-2.5 max-md:px-4">
      <YouTubeIcon :off="lost" />
      <h2 id="yt-band-h" class="min-w-0 flex-1 truncate text-small font-medium">YouTube</h2>
      <span v-if="period" class="tnum shrink-0 text-cap text-fg-3">{{ period }}</span>
    </div>

    <!-- One line and one action -->
    <div v-if="lost" class="flex flex-wrap items-center gap-3 px-5 py-4 max-md:px-4">
      <p class="flex min-w-0 flex-1 items-center gap-2 text-small"><Icon name="alert" class="shrink-0 text-warn" /> {{ channel.title }} needs to be reconnected.</p>
      <RouterLink :to="settingsTo" class="btn btn-secondary max-md:h-11">Reconnect YouTube</RouterLink>
    </div>
    <div v-else-if="error && !data" class="flex flex-wrap items-center gap-3 px-5 py-4 max-md:px-4">
      <p role="alert" class="min-w-0 flex-1 text-small text-bad">{{ error }}</p>
      <button type="button" class="btn btn-secondary max-md:h-11" @click="load">Try again</button>
    </div>

    <template v-else>
      <!-- The lines between figures are the grid's gaps, as in the Facebook band. -->
      <div class="grid grid-cols-2 gap-px bg-line" :class="{ 'lg:grid-cols-4': wide }">
        <template v-if="data">
          <div v-for="s in stats" :key="s.label" class="min-w-0 bg-surface px-5 py-4 max-md:px-4 max-md:py-3">
            <p class="tnum truncate text-stat font-semibold">{{ s.value }}</p>
            <p class="mt-1 flex items-baseline justify-between gap-2 text-cap text-fg-3">
              <span class="truncate">{{ s.label }}</span>
              <span v-if="s.change" class="tnum font-medium" :class="s.up ? 'text-ok' : 'text-bad'">{{ s.change }}</span>
            </p>
          </div>
        </template>
        <template v-else>
          <div v-for="i in wide ? 4 : 2" :key="i" class="bg-surface px-5 py-4 max-md:px-4 max-md:py-3" aria-hidden="true">
            <p class="text-stat"><span class="bone inline-block h-[0.8em] w-20 align-middle" /></p>
            <p class="mt-1 text-cap"><span class="bone inline-block h-[0.8em] w-16 align-middle" /></p>
          </div>
        </template>
      </div>

      <div v-if="wide" class="border-t border-line px-5 py-4 max-md:px-4">
        <h3 class="mb-3 text-cap text-fg-3">Views by day</h3>
        <div v-if="bars.length" class="flex h-[120px] items-end gap-[3px] max-md:h-[88px]" role="img" :aria-label="`${channel.title}: daily views from ${shortDay(bars[0]!.day)} to ${shortDay(bars.at(-1)!.day)}`">
          <div v-for="b in bars" :key="b.day" class="group relative flex-1 rounded-t-sm bg-accent/70 hover:bg-accent" :style="{ height: `${b.h}%` }">
            <span
              class="tnum pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded bg-raised px-1.5 py-0.5 text-cap whitespace-nowrap shadow-lg ring-1 ring-line-strong group-hover:block"
              >{{ shortDay(b.day) }} · {{ num(b.value) }}</span
            >
          </div>
        </div>
        <div v-else class="bone h-[120px] rounded max-md:h-[88px]" aria-hidden="true" />
        <div class="tnum mt-2 flex h-4 justify-between text-cap text-fg-3">
          <template v-if="bars.length"><span>{{ shortDay(bars[0]!.day) }}</span><span>{{ shortDay(bars.at(-1)!.day) }}</span></template>
        </div>
      </div>
      <!-- The totals came, the 28 days didn't: one line and the one action, in the band's own last row. -->
      <div v-else-if="data?.daysFailed" class="flex items-center gap-2.5 border-t border-line px-5 py-2.5 max-md:px-4">
        <Icon name="alert" class="shrink-0 text-warn" />
        <p role="status" class="min-w-0 flex-1 text-small text-fg-2">Couldn’t read the last 28 days from YouTube.</p>
        <button type="button" class="btn btn-secondary shrink-0 max-md:h-[44px]" :disabled="loading" @click="load">Try again</button>
      </div>
      <p v-else-if="data && channel.analytics" class="border-t border-line px-5 py-3 text-cap text-fg-3 max-md:px-4">YouTube hasn’t counted this channel’s days yet. They appear within about three days.</p>
      <div v-else-if="data?.canReconnect" class="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3 max-md:px-4">
        <p class="min-w-0 flex-1 text-small text-fg-2">Reconnect YouTube to see the last 28 days: views, watch time and views by day.</p>
        <RouterLink :to="settingsTo" class="btn btn-secondary max-md:h-11">Reconnect YouTube</RouterLink>
      </div>
    </template>
  </section>
</template>
