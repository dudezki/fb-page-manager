<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { ContributorStat } from "../api";
import { num, usd } from "../format";
import Avatar from "./Avatar.vue";
import Drawer from "./Drawer.vue";

/**
 * Home band for the super admin: where everyone's uploads stand across all Pages (theirs included), the views
 * they earned and what their AI artwork cost. People arrive ranked by uploads. The band shows as many as the
 * width allows; the rest sit behind "More…", which opens everyone in a panel.
 */
const props = defineProps<{ people: ContributorStat[] }>();

const STATUSES = [
  { key: "published", label: "Published", short: "published", cls: "bg-ok" },
  { key: "scheduled", label: "Scheduled", short: "scheduled", cls: "bg-accent" },
  { key: "waiting", label: "Waiting for review", short: "waiting", cls: "bg-warn" },
  { key: "failed", label: "Failed", short: "failed", cls: "bg-bad" },
  { key: "removed", label: "Removed from Facebook", short: "removed", cls: "bg-fg-3/60" },
] as const;
/** "Removed" is rare, so its key is listed only when someone has one. */
const legend = computed(() => STATUSES.filter((s) => s.key !== "removed" || props.people.some((p) => p.removed > 0)));

/** Every bar is drawn against the top uploader, so lengths compare across people. */
const most = computed(() => Math.max(1, ...props.people.map((p) => p.uploads)));
const rows = computed(() =>
  props.people.map((p, i) => {
    const parts = STATUSES.filter((s) => p[s.key] > 0).map((s) => ({ ...s, count: p[s.key], width: `${(p[s.key] / most.value) * 100}%` }));
    return { ...p, rank: i + 1, parts, summary: parts.map((s) => `${s.count} ${s.short}`).join(", ") };
  }),
);
const totals = computed(() => {
  const views = props.people.reduce((n, p) => n + (p.views ?? 0), 0);
  const uploads = props.people.reduce((n, p) => n + p.uploads, 0);
  const spend = props.people.reduce((n, p) => n + p.spendUsd, 0);
  const bits = [`${num(uploads)} ${uploads === 1 ? "upload" : "uploads"}`];
  if (props.people.some((p) => p.views !== null)) bits.push(`${num(views)} views`);
  if (spend > 0) bits.push(`${usd(spend)} AI spend`);
  return bits.join(" · ");
});

// Desktop: fit whole tiles to the row. When not everyone fits, the last slot becomes the More tile.
const TILE_MIN = 236;
const MORE_WIDTH = 168;
const PHONE_ROWS = 3;
const tilesEl = ref<HTMLElement>();
const width = ref(0);
let observer: ResizeObserver | undefined;
onMounted(() => {
  if (!tilesEl.value) return;
  observer = new ResizeObserver((e) => e[0] && (width.value = e[0].contentRect.width));
  observer.observe(tilesEl.value);
});
onBeforeUnmount(() => observer?.disconnect());

const shownCount = computed(() => {
  const n = rows.value.length;
  if (!width.value || Math.floor(width.value / TILE_MIN) >= n) return n;
  return Math.max(1, Math.floor((width.value - MORE_WIDTH) / TILE_MIN));
});
const shown = computed(() => rows.value.slice(0, shownCount.value));
const hidden = computed(() => rows.value.slice(shownCount.value));
const phoneHidden = computed(() => Math.max(0, rows.value.length - PHONE_ROWS));
const people = (n: number) => `${n} more ${n === 1 ? "person" : "people"}`;

const allOpen = ref(false);
</script>

<template>
  <section class="panel overflow-hidden" aria-labelledby="contributors-h">
    <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 px-5 pt-4 pb-3.5 max-md:px-4">
      <h2 id="contributors-h" class="text-section font-semibold">Contributors</h2>
      <p class="flex-1 text-cap whitespace-nowrap text-fg-3">All Pages · last 28 days</p>
      <p class="tnum text-small text-fg-2">{{ totals }}</p>
    </div>

    <!-- Desktop: ranked tiles, then More… -->
    <div ref="tilesEl" class="flex border-t border-line max-md:hidden">
      <ul class="flex min-w-0 flex-1 divide-x divide-line">
        <li v-for="p in shown" :key="p.id" class="flex min-w-0 flex-1 flex-col px-5 pt-4 pb-3.5">
          <div class="tnum flex items-end gap-2">
            <p class="flex flex-1 items-baseline gap-1.5">
              <span class="text-stat leading-none font-semibold" :class="{ 'text-fg-3': !p.uploads }">{{ p.uploads }}</span>
              <span class="text-small text-fg-2">{{ p.uploads === 1 ? "upload" : "uploads" }}</span>
            </p>
            <p v-if="p.views !== null" class="text-right text-small leading-tight">
              <span class="block font-medium">{{ num(p.views) }} views</span>
              <span class="block text-cap text-fg-3">{{ num(p.viewsPerMovie) }} per movie</span>
            </p>
          </div>
          <div
            class="mt-3 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-raised"
            role="img"
            :aria-label="p.uploads ? `Uploads by status: ${p.summary}` : 'No uploads'"
          >
            <span v-for="s in p.parts" :key="s.key" class="min-w-1 rounded-full" :class="s.cls" :style="{ width: s.width }" />
          </div>
          <ul v-if="p.uploads" class="tnum mt-3 flex min-h-9 flex-1 flex-wrap content-start gap-x-3 gap-y-0.5 text-cap text-fg-2">
            <li v-for="s in p.parts" :key="s.key" class="flex items-center gap-1.5">
              <span class="size-1.5 rounded-full" :class="s.cls" aria-hidden="true" />{{ s.count }} {{ s.short }}
            </li>
          </ul>
          <p v-else class="mt-3 min-h-9 flex-1 text-cap text-fg-3">No uploads in the last 28 days</p>
          <div class="mt-3 flex items-center gap-2.5 border-t border-line pt-3">
            <Avatar :name="p.name" :size="32" />
            <p class="min-w-0 flex-1">
              <span class="block truncate text-body font-medium" :title="p.name">{{ p.name }}</span>
              <span v-if="p.role === 'owner'" class="block text-cap text-fg-3">Super admin</span>
            </p>
            <p class="tnum text-right leading-tight">
              <span class="block text-body font-medium" :class="{ 'text-fg-3': !p.spendUsd }">{{ usd(p.spendUsd) }}</span>
              <span class="block text-cap text-fg-3">AI spend</span>
            </p>
          </div>
        </li>
      </ul>
      <button
        v-if="hidden.length"
        type="button"
        class="flex shrink-0 flex-col items-center justify-center gap-2.5 border-l border-line bg-raised transition-colors hover:bg-hover focus-visible:bg-hover"
        :style="{ width: `${MORE_WIDTH}px` }"
        aria-haspopup="dialog"
        @click="allOpen = true"
      >
        <span class="flex -space-x-2" aria-hidden="true">
          <Avatar v-for="p in hidden.slice(0, 3)" :key="p.id" :name="p.name" :size="32" class="ring-2 ring-raised" />
        </span>
        <span class="text-body font-medium">More…</span>
        <span class="text-cap text-fg-3">{{ people(hidden.length) }}</span>
      </button>
    </div>

    <!-- Phone: top three as rows, then More… -->
    <div class="md:hidden">
      <ul class="divide-y divide-line border-t border-line">
        <li v-for="p in rows.slice(0, PHONE_ROWS)" :key="p.id" class="px-4 py-3">
          <div class="flex items-center gap-2.5">
            <Avatar :name="p.name" :size="32" />
            <p class="min-w-0 flex-1">
              <span class="block truncate text-body font-medium">{{ p.name }}</span>
              <span class="tnum block truncate text-cap text-fg-3">
                <template v-if="p.views !== null">{{ num(p.views) }} views · </template>{{ usd(p.spendUsd) }} AI spend
              </span>
            </p>
            <p class="tnum flex items-baseline gap-1">
              <span class="text-[20px] leading-none font-semibold" :class="{ 'text-fg-3': !p.uploads }">{{ p.uploads }}</span>
              <span class="text-cap text-fg-2">{{ p.uploads === 1 ? "upload" : "uploads" }}</span>
            </p>
          </div>
          <div
            class="mt-2.5 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-raised"
            role="img"
            :aria-label="p.uploads ? `Uploads by status: ${p.summary}` : 'No uploads'"
          >
            <span v-for="s in p.parts" :key="s.key" class="min-w-1 rounded-full" :class="s.cls" :style="{ width: s.width }" />
          </div>
        </li>
      </ul>
      <div class="border-t border-line px-4 py-3">
        <button type="button" class="btn btn-secondary w-full justify-center" aria-haspopup="dialog" @click="allOpen = true">
          <template v-if="phoneHidden"
            >More… <span class="text-small font-normal text-fg-3">{{ people(phoneHidden) }}</span></template
          >
          <template v-else>See details</template>
        </button>
      </div>
    </div>

    <Drawer :open="allOpen" title="All contributors" :subtitle="`All Pages · last 28 days · ${totals}`" @close="allOpen = false">
      <ul class="-mt-1 mb-3 flex flex-wrap gap-x-4 gap-y-1 text-cap text-fg-2" aria-label="Status colours">
        <li v-for="s in legend" :key="s.key" class="flex items-center gap-1.5">
          <span class="size-1.5 rounded-full" :class="s.cls" aria-hidden="true" />{{ s.label }}
        </li>
      </ul>
      <ol class="-mx-5 divide-y divide-line border-t border-line">
        <li v-for="p in rows" :key="p.id" class="flex items-center gap-3 px-5 py-3">
          <span class="tnum w-4 shrink-0 text-cap font-medium text-fg-3" aria-hidden="true">{{ p.rank }}</span>
          <Avatar :name="p.name" :size="32" />
          <div class="min-w-0 flex-1">
            <p class="flex items-baseline gap-2">
              <span class="truncate text-body font-medium">{{ p.name }}</span>
              <span v-if="p.role === 'owner'" class="shrink-0 text-cap text-fg-3">Super admin</span>
            </p>
            <div
              class="mt-1.5 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-hover"
              role="img"
              :aria-label="p.uploads ? `Uploads by status: ${p.summary}` : 'No uploads'"
            >
              <span v-for="s in p.parts" :key="s.key" class="min-w-1 rounded-full" :class="s.cls" :style="{ width: s.width }" />
            </div>
            <p v-if="p.uploads" class="tnum mt-1.5 truncate text-cap text-fg-3">{{ p.summary }}</p>
          </div>
          <p class="tnum shrink-0 text-right leading-tight">
            <span class="block text-small font-medium" :class="{ 'text-fg-3': !p.uploads }">{{ p.uploads }} {{ p.uploads === 1 ? "upload" : "uploads" }}</span>
            <span class="block text-cap text-fg-3">{{ p.views !== null ? `${num(p.views)} views` : p.uploads ? "No views yet" : "Nothing in 28 days" }}</span>
            <span class="block text-cap text-fg-3">{{ usd(p.spendUsd) }} AI spend</span>
          </p>
        </li>
      </ol>
    </Drawer>
  </section>
</template>
