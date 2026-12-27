<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { api, type Earnings, type EarningsPeriod } from "../../api";
import { money, num, pct, shortDay } from "../../format";
import { useAppStore } from "../../stores/app";
import EmptyState from "../EmptyState.vue";
import FacebookIcon from "../FacebookIcon.vue";
import Icon from "../Icon.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import StatusBar from "../StatusBar.vue";
import BoneLine from "../skeletons/BoneLine.vue";
import HomeTabs from "./HomeTabs.vue";

/**
 * Home's Earnings tab (Figma 94 C, 100 B): what Facebook estimates the Page earned over 7, 28 or 90 days from every
 * programme, day by day, with Content Monetization as one part of it, Facebook's own split of that part and the
 * posts that earned most wherever Facebook gives them. Super admin only; the server refuses
 * everyone else. Everything is read from what the last sync stored, so changing the period asks Facebook nothing.
 * `ideas` and `audience` are the counts beside the other tabs, kept while this one shows. `syncedAt` is when earnings
 * were last read: a new time means new days to show.
 */
const props = defineProps<{ ideas?: number; audience?: number; syncedAt?: string | null }>();
const store = useAppStore();
const page = computed(() => store.selectedPage);

const PERIODS: EarningsPeriod[] = [7, 28, 90];
const days = ref<EarningsPeriod>(28);
const data = ref<Earnings | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
let asked = 0;

async function load() {
  const id = page.value?.id;
  if (!id) return (data.value = null);
  const mine = ++asked;
  // Bones only for a first look at this Page; a new period keeps the old figures until the new ones arrive.
  loading.value = !data.value;
  try {
    const got = await api.earnings(id, days.value);
    if (mine !== asked) return;
    data.value = got;
    error.value = null;
  } catch (e) {
    if (mine === asked) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (mine === asked) loading.value = false;
  }
}
watch(
  () => page.value?.id,
  () => {
    data.value = null;
    load();
  },
  { immediate: true },
);
// A sync stores new days: read them.
watch(() => props.syncedAt, load);
function pick(d: EarningsPeriod) {
  if (d === days.value) return;
  days.value = d;
  load();
}

/** What is not Content Monetization. Facebook gives the app one sum for it, so it is one line. */
const OTHER = "Stars, subscriptions and other";
const cash = (n: number) => money(n, data.value?.currency);
const has = computed(() => !!data.value && data.value.total.value !== null);
const figures = computed(() => {
  const d = data.value;
  if (!d || d.total.value === null) return [];
  const out = [{ label: "Estimated earnings", value: cash(d.total.value), change: d.total.change }];
  if (d.parts) out.push({ label: OTHER, value: cash(d.parts.other), change: d.parts.otherChange }, { label: "Content monetization", value: cash(d.parts.content), change: d.parts.contentChange });
  return out;
});

/** The days Facebook has counted, then the ones since that it hasn't: those stand as dashed outlines, never as zero. */
const bars = computed(() => {
  const d = data.value;
  if (!d?.series.length || !d.through) return [];
  const max = Math.max(...d.series.map((p) => p.value), 0.01);
  // `part`: how much of the bar is Content Monetization, drawn as its top.
  const out: { day: string; value: number | null; content: number | null; h: number; part: number }[] = d.series.map((p) => ({
    day: p.day,
    value: p.value,
    content: d.parts ? p.content : null,
    h: Math.max(2, (p.value / max) * 100),
    part: d.parts && p.content && p.value > 0 ? Math.min(100, (p.content / p.value) * 100) : 0,
  }));
  const ymd = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
  const today = ymd(new Date());
  // At most a week of them: beyond that the trouble is the sync, and the line under the Page's name says so.
  for (let t = new Date(`${d.through}T12:00:00`), i = 0; i < 7; i++) {
    t.setDate(t.getDate() + 1);
    if (ymd(t) >= today) break;
    out.push({ day: ymd(t), value: null, content: null, h: 0, part: 0 });
  }
  return out;
});
const uncounted = computed(() => {
  return bars.value.filter((b) => b.value === null).map((b) => b.day);
});
const uncountedWords = computed(() => {
  const u = uncounted.value;
  if (!u.length) return "";
  const names = u.length === 1 ? shortDay(u[0]!) : `${shortDay(u[0]!)} to ${shortDay(u.at(-1)!)}`;
  return `${names} ${u.length === 1 ? "is" : "are"} still being counted by Facebook.`;
});

/** The rest first, then Content Monetization as Facebook splits it. */
const sources = computed(() => {
  const d = data.value;
  if (!d) return [];
  const split = d.sources.map((s) => ({ key: s.source, label: sourceName(s.source), amount: s.amount }));
  return d.parts && d.parts.other > 0 ? [{ key: "@other", label: OTHER, amount: d.parts.other }, ...split] : split;
});
const sourceMax = computed(() => Math.max(...sources.value.map((s) => s.amount), 0.01));
/** Facebook's own name for a source ("video_reels"), in words. */
const sourceName = (s: string) => {
  const w = s.replace(/[_-]+/g, " ").trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
};
const kind = { reel: "Reel", video: "Video" } as const;
</script>

<template>
  <!-- Tablet and desktop: the tab row, with the period at its end. Phones: this is its own screen, so a way back. -->
  <HomeTabs :ideas="props.ideas" :audience="props.audience">
    <div v-if="has" role="group" aria-label="Period" class="flex overflow-hidden rounded-md border border-line-strong">
      <button
        v-for="p in PERIODS"
        :key="p"
        type="button"
        class="h-[30px] border-l border-line-strong px-3 text-small first:border-l-0"
        :class="p === days ? 'bg-hover font-medium text-fg' : 'text-fg-2 hover:bg-raised hover:text-fg'"
        :aria-pressed="p === days"
        @click="pick(p)"
      >
        {{ p }} days
      </button>
    </div>
  </HomeTabs>
  <div class="mb-3 md:hidden">
    <RouterLink :to="{ name: 'home' }" class="-ml-2 inline-flex h-[44px] items-center gap-1 px-2 text-body font-semibold">
      <Icon name="chevron-left" :size="20" class="text-fg-2" /> Earnings
    </RouterLink>
    <div v-if="has" role="group" aria-label="Period" class="mt-1 flex gap-2">
      <button
        v-for="p in PERIODS"
        :key="p"
        type="button"
        class="h-[44px] rounded-full border border-line-strong px-4 text-body"
        :class="p === days ? 'bg-hover font-medium text-fg' : 'text-fg-2'"
        :aria-pressed="p === days"
        @click="pick(p)"
      >
        {{ p }} days
      </button>
    </div>
  </div>

  <!-- Loading: the summary and the chart, at the size they will have. -->
  <SkeletonRegion v-if="loading" label="Loading earnings…">
    <section class="panel mb-6 overflow-hidden max-md:mb-3">
      <div class="grid gap-px bg-line md:grid-cols-3">
        <div v-for="i in 3" :key="i" class="bg-surface px-5 py-4 max-md:px-4 max-md:py-3">
          <BoneLine :line="32" class="w-28" />
          <BoneLine :line="16" class="mt-1 w-32 max-w-full" />
        </div>
      </div>
    </section>
    <section class="panel p-5 max-md:p-4">
      <BoneLine :line="20" class="mb-4 w-32" />
      <div class="flex h-[160px] items-end gap-[3px]">
        <span v-for="i in 28" :key="i" class="bone flex-1 rounded-b-none" :style="{ height: `${30 + ((i * 37) % 60)}%` }" />
      </div>
      <div class="mt-2 flex justify-between"><BoneLine :line="16" class="w-10" /><BoneLine :line="16" class="w-10" /></div>
    </section>
  </SkeletonRegion>

  <p v-else-if="error && !data" role="alert" class="notice notice-bad">
    Couldn’t load earnings. <button type="button" class="font-medium underline" @click="load">Try again</button>
  </p>

  <template v-else-if="data">
    <!-- Facebook refused and nothing is stored: say whose access is missing and where to fix it. With amounts stored
         they stay on show, and the line under the Page's name carries the warning and the way to reconnect. -->
    <EmptyState
      v-if="!has && data.state === 'denied'"
      graphic="numbers"
      title="Earnings need access"
      text="Facebook only shares them when the person who connected this Page can see its monetization insights."
    >
      <RouterLink v-if="page" :to="`/settings/pages/${page.id}`" class="btn btn-secondary">Reconnect the Page</RouterLink>
    </EmptyState>
    <EmptyState
      v-else-if="!has"
      graphic="numbers"
      title="No earnings yet"
      :text="data.state === null ? 'They appear after the next sync, once this Page is in Facebook’s Content Monetization.' : 'They appear once this Page is in Facebook’s Content Monetization.'"
    />

    <div v-else class="fade-in">
      <!-- Summary: the figure leads, what it counts sits below. -->
      <section aria-label="Summary" class="panel mb-6 overflow-hidden max-md:mb-3">
        <div class="grid gap-px bg-line" :class="figures.length > 1 ? 'md:grid-cols-3' : ''">
          <div v-for="f in figures" :key="f.label" class="min-w-0 bg-surface px-5 py-4 max-md:px-4 max-md:py-3">
            <p class="tnum truncate text-stat font-semibold">{{ f.value }}</p>
            <p class="mt-1 flex items-center justify-between gap-2 text-cap text-fg-3">
              <span class="flex min-w-0 items-center gap-1.5"><FacebookIcon v-if="f.label === 'Estimated earnings'" /><span class="truncate">{{ f.label }}</span></span>
              <span v-if="pct(f.change)" class="tnum font-medium" :class="(f.change ?? 0) >= 0 ? 'text-ok' : 'text-bad'">{{ pct(f.change) }}</span>
            </p>
          </div>
        </div>
      </section>

      <div class="grid grid-cols-[minmax(0,1fr)] gap-6 max-md:gap-3" :class="sources.length ? 'lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]' : ''">
        <section class="panel min-w-0 p-5 max-md:p-4" aria-labelledby="earn-day-h">
          <div class="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 id="earn-day-h" class="text-section font-semibold">Earnings by day</h2>
            <p v-if="data.parts" class="flex flex-wrap gap-x-4 gap-y-1 text-cap text-fg-3">
              <span class="flex items-center gap-1.5"><span class="size-2 rounded-[2px] bg-accent/70" aria-hidden="true" />{{ OTHER }}</span>
              <span class="flex items-center gap-1.5"><span class="size-2 rounded-[2px] bg-fg/55" aria-hidden="true" />Content monetization</span>
            </p>
          </div>
          <div class="flex h-[160px] items-end gap-[3px]" role="img" :aria-label="`Estimated earnings for each of ${data.series.length} days, to ${shortDay(data.through!)}. ${uncountedWords}`">
            <div
              v-for="b in bars"
              :key="b.day"
              class="group relative min-w-0 flex-1"
              :class="b.value === null ? 'h-1/3 rounded-t-sm border border-b-0 border-dashed border-line-strong' : 'rounded-t-sm bg-accent/70 hover:bg-accent'"
              :style="b.value === null ? undefined : { height: `${b.h}%` }"
            >
              <span
                class="tnum pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded bg-raised px-1.5 py-0.5 text-cap whitespace-nowrap shadow-lg ring-1 ring-line-strong group-hover:block"
                >{{ shortDay(b.day) }} · {{ b.value === null ? "not counted yet" : cash(b.value) }}{{ b.content ? ` · ${cash(b.content)} content monetization` : "" }}</span
              >
              <span v-if="b.part" class="absolute inset-x-0 top-0 block rounded-t-sm bg-fg/55" :style="{ height: `max(2px, ${b.part}%)` }" aria-hidden="true" />
            </div>
          </div>
          <div class="tnum mt-2 flex justify-between text-cap text-fg-3">
            <span>{{ bars[0] ? shortDay(bars[0].day) : "" }}</span><span>{{ bars.at(-1) ? shortDay(bars.at(-1)!.day) : "" }}</span>
          </div>
          <p v-if="uncountedWords" class="mt-2 text-cap text-fg-3">{{ uncountedWords }}</p>
        </section>

        <section v-if="sources.length" class="panel min-w-0 p-5 max-md:p-4" aria-labelledby="earn-src-h">
          <h2 id="earn-src-h" class="mb-4 text-section font-semibold">Where it came from</h2>
          <ul class="space-y-3.5">
            <li v-for="s in sources" :key="s.key" class="grid grid-cols-[minmax(0,13.5rem)_minmax(2.5rem,1fr)_auto] items-center gap-3 text-small">
              <span class="truncate" :title="s.label">{{ s.label }}</span>
              <span class="h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden="true"><span class="block h-full rounded-full bg-accent" :style="{ width: `${Math.max(3, (s.amount / sourceMax) * 100)}%` }" /></span>
              <span class="tnum text-right">{{ cash(s.amount) }}</span>
            </li>
          </ul>
        </section>
      </div>

      <!-- Top earners: only where Facebook gives a post its own amount. The row is the link. -->
      <section v-if="data.posts.length" class="panel mt-6 overflow-hidden max-md:mt-3" aria-labelledby="earn-top-h">
        <!-- A post's amount is what it earned to date, not only inside the period: say so once, beside the heading. -->
        <div class="flex items-baseline gap-3 px-5 pt-4 pb-2 max-md:flex-col max-md:gap-0.5 max-md:px-4">
          <h2 id="earn-top-h" class="shrink-0 text-section font-semibold">Top earners</h2>
          <span class="min-w-0 truncate text-cap text-fg-3 max-md:whitespace-normal">Posted in the last {{ data.days }} days, earned to date</span>
        </div>
        <!-- Phones: stacked rows. -->
        <ul class="divide-y divide-line border-t border-line md:hidden">
          <li v-for="p in data.posts" :key="p.id">
            <component
              :is="p.batchId ? RouterLink : 'a'"
              v-bind="p.batchId ? { to: { name: 'batch', params: { id: p.batchId } } } : { href: p.permalink ?? undefined, target: '_blank', rel: 'noopener' }"
              class="flex min-h-[44px] items-center gap-3 px-4 py-3"
            >
              <span class="min-w-0 flex-1">
                <span class="block truncate text-body font-medium">{{ p.title || "Untitled" }}</span>
                <span class="tnum block text-cap text-fg-3">{{ kind[p.format] }} · {{ num(p.views) }} views</span>
              </span>
              <span class="tnum text-body font-medium">{{ cash(p.earnings) }}</span>
            </component>
          </li>
        </ul>
        <table class="tnum w-full text-small max-md:hidden">
          <thead>
            <tr class="border-b border-line text-left text-cap text-fg-3">
              <th scope="col" class="py-2 pr-4 pl-5 font-normal">Title</th>
              <th scope="col" class="w-24 px-4 py-2 font-normal">Type</th>
              <th scope="col" class="w-28 px-4 py-2 text-right font-normal">Views</th>
              <th scope="col" class="w-28 py-2 pr-5 pl-4 text-right font-normal">Earned</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line">
            <tr v-for="p in data.posts" :key="p.id" class="relative hover:bg-raised">
              <td class="max-w-0 py-3 pr-4 pl-5">
                <component
                  :is="p.batchId ? RouterLink : 'a'"
                  v-bind="p.batchId ? { to: { name: 'batch', params: { id: p.batchId } } } : { href: p.permalink ?? undefined, target: '_blank', rel: 'noopener' }"
                  class="block truncate after:absolute after:inset-0"
                  >{{ p.title || "Untitled" }}</component
                >
              </td>
              <td class="px-4 py-3 text-fg-2">{{ kind[p.format] }}</td>
              <td class="px-4 py-3 text-right text-fg-2">{{ num(p.views) }}</td>
              <td class="py-3 pr-5 pl-4 text-right font-medium">{{ cash(p.earnings) }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <StatusBar>
        <span class="flex-1">{{ data.basis === "content" ? "Content Monetization only: Facebook has not shared this Page’s other earnings." : "Estimates from Facebook. Final amounts can change after its reviews." }}</span>
        <span v-if="data.through" class="tnum">Counted to {{ shortDay(data.through) }}</span>
      </StatusBar>
    </div>
  </template>
</template>
