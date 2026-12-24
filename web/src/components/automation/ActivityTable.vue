<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { usd } from "../../format";
import { automationApi, clock, replyCost, shortDay, type Activity, type ActivityFilter, type ActivityRange, type ActivityRow } from "../../lib/automationApi";
import { useHoverCard } from "../../lib/hoverCard";
import { useAppStore } from "../../stores/app";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "../skeletons/BoneLine.vue";
import ActivityCard from "./ActivityCard.vue";
import StateNote from "./StateNote.vue";
import { isAway, onBack } from "../../lib/attention";
import EmptyState from "../EmptyState.vue";

/** Every automatic message, and who paused or took over, on one Page (Figma 53). A plain reply carries no mark. */
const props = defineProps<{ pageId: string; canTry: boolean }>();
const emit = defineEmits<{ playground: [] }>();

const app = useAppStore(); // the Inbox opens on the selected Page, so a row selects this one first
const FILTERS: { value: ActivityFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "handover", label: "Handed over" },
  { value: "not_sent", label: "Not sent" },
  { value: "failed", label: "Failed" },
];
const RANGES: { value: ActivityRange; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];
const filter = ref<ActivityFilter>("all");
const range = ref<ActivityRange>("today");
const search = ref("");
const page = ref(0);
const data = ref<Activity | null>(null);
const failed = ref(false);
const loading = ref(true);
const skeleton = useSkeleton(() => loading.value && !data.value);
let seq = 0;

async function load(quiet = false) {
  const mine = ++seq;
  if (!quiet) loading.value = true;
  try {
    const r = await automationApi.activity(props.pageId, { filter: filter.value, range: range.value, q: search.value.trim(), page: page.value });
    if (mine !== seq) return;
    data.value = r;
    failed.value = false;
  } catch {
    if (mine === seq && !quiet) failed.value = true;
  } finally {
    if (mine === seq) loading.value = false;
  }
}
let typing: ReturnType<typeof setTimeout> | undefined;
watch(search, () => {
  clearTimeout(typing);
  typing = setTimeout(() => ((page.value = 0), void load()), 250);
});
watch([filter, range], () => ((page.value = 0), void load()));
watch(
  () => props.pageId,
  () => ((data.value = null), (page.value = 0), void load()),
  { immediate: true },
);
const go = (n: number) => ((page.value += n), void load());
const timer = setInterval(() => !isAway() && void load(true), 20_000);
const stopOnBack = onBack(() => void load(true));
onBeforeUnmount(() => {
  clearInterval(timer);
  stopOnBack();
  clearTimeout(typing);
});

const hover = useHoverCard<ActivityRow>();
const time = (r: ActivityRow) => (range.value === "today" ? clock(r.at) : `${shortDay(r.at)}, ${clock(r.at)}`);
const MODE = { off: "Switched the assistant off", test: "Switched the assistant to Test", on: "Switched the assistant on" } as Record<string, string>;

/** The exception on a row, if there is one. */
function mark(r: ActivityRow): { text: string; tone: "warn" | "bad" | "quiet" } | null {
  if (r.type === "event") {
    const chat = r.message || "a chat";
    const what = {
      pause: r.reason ? `Paused itself: ${r.reason}` : "Paused the assistant",
      resume: "Resumed the assistant",
      take_over: `Took over ${chat}${r.reason ? ` ${r.reason}` : ""}`,
      give_back: `Gave ${chat} back to the assistant`,
      mode: MODE[r.reason ?? ""] ?? "Changed the mode",
      deploy: "Deployed the workflow",
      rollback: `Rolled back to the version of ${r.reason ? shortDay(r.reason) : "before"}`,
    }[r.event!];
    return { text: `${what}${r.contributor ? " (contributor)" : ""}`, tone: r.event === "pause" && r.reason ? "warn" : "quiet" };
  }
  const test = r.mode === "test";
  if (r.outcome === "handover") return { text: `${test ? "Test, would hand over" : "Handed over"}: ${r.reason ?? "to the team"}`, tone: "warn" };
  if (r.outcome === "not_sent") return { text: `${test ? "Test, would not send" : "Not sent"}: ${r.reason}`, tone: "warn" };
  if (r.outcome === "failed") return { text: `Failed: ${r.reason}`, tone: "bad" };
  if (r.outcome === "skipped") return { text: `Skipped: ${r.reason}`, tone: "quiet" };
  return r.outcome === "test" ? { text: "Test, not sent", tone: "quiet" } : null;
}
const rows = computed(() => (data.value?.rows ?? []).map((r) => ({ r, mark: mark(r) })));
const TONE = { warn: "text-warn", bad: "text-bad", quiet: "text-fg-3" };
const linkOf = (r: ActivityRow) => (r.threadId ? { name: "inbox-thread", params: { threadId: r.threadId } } : null);

const summary = computed(() => {
  const t = data.value?.totals;
  if (!t) return "";
  return [
    RANGES.find((x) => x.value === range.value)!.label,
    t.sent && `${t.sent} sent`,
    t.test && `${t.test} in test`,
    t.handover && `${t.handover} handed over`,
    t.not_sent && `${t.not_sent} not sent`,
    t.skipped && `${t.skipped} skipped`,
    t.failed && `${t.failed} failed`,
    t.cost && usd(t.cost),
  ]
    .filter(Boolean)
    .join(" · ");
});
const from = computed(() => (data.value ? data.value.page * data.value.pageSize + 1 : 0));
const to = computed(() => (data.value ? from.value + data.value.rows.length - 1 : 0));
const narrowed = computed(() => filter.value !== "all" || !!search.value.trim());
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 md:px-6">
      <div role="radiogroup" aria-label="Show" class="flex rounded-md border border-line-strong max-md:w-full">
        <button
          v-for="f in FILTERS"
          :key="f.value"
          type="button"
          role="radio"
          :aria-checked="filter === f.value"
          class="h-8 border-line-strong px-3.5 text-small font-medium outline-offset-[-2px] first:rounded-l-[5px] last:rounded-r-[5px] not-first:border-l max-md:h-11 max-md:flex-1 max-md:px-1"
          :class="filter === f.value ? 'bg-accent-soft text-accent' : 'text-fg-2 hover:bg-hover hover:text-fg'"
          @click="filter = f.value"
        >
          {{ f.label }}
        </button>
      </div>
      <Dropdown v-model="range" label="Period" :options="RANGES" class="!h-[34px] max-md:!h-11" />
      <label class="relative ml-auto w-[220px] max-md:w-full max-md:flex-1">
        <span class="sr-only">Search customers</span>
        <Icon name="search" class="absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3" />
        <input v-model="search" type="search" maxlength="100" placeholder="Search customers" class="field h-[34px] !pl-8 max-md:h-11" />
      </label>
    </div>

    <SkeletonRegion v-if="skeleton" label="Loading activity…">
      <div class="h-[34px] border-b border-line max-md:hidden" />
      <div v-for="i in 8" :key="i" class="flex h-11 items-center gap-10 border-b border-line px-4 md:px-6"><BoneLine :line="18" class="w-14" /><BoneLine :line="18" class="w-28" /><BoneLine :line="18" class="w-1/3" /></div>
    </SkeletonRegion>
    <StateNote v-else-if="failed" text="Couldn’t load activity." bad><button type="button" class="btn btn-secondary" @click="load()">Try again</button></StateNote>
    <div v-else-if="data && !rows.length" class="flex flex-1 flex-col justify-center">
      <EmptyState v-if="narrowed" graphic="no-match" title="No replies match">
        <button type="button" class="btn btn-secondary max-md:h-11" @click="((filter = 'all'), (search = ''))">Show everything</button>
      </EmptyState>
      <EmptyState v-else graphic="automation" :title="range === 'today' ? 'No automatic replies yet today' : 'No automatic replies yet'" text="Every reply the assistant drafts or sends is listed here.">
        <button v-if="canTry" type="button" class="btn btn-secondary max-md:h-11" @click="emit('playground')">Open the Playground</button>
      </EmptyState>
    </div>

    <div v-else-if="data" class="min-h-0 flex-1 overflow-auto" :aria-busy="loading">
      <table class="w-full table-fixed border-collapse text-left text-small md:min-w-[960px]">
        <thead class="text-cap text-fg-3 max-md:hidden">
          <tr class="border-b border-line">
            <th scope="col" class="py-2.5 pr-3 pl-6 font-normal" :class="range === 'today' ? 'w-[100px]' : 'w-[150px]'">Time</th>
            <th scope="col" class="w-[15%] px-3 font-normal">Customer</th>
            <th scope="col" class="w-[17%] px-3 font-normal">Step</th>
            <th scope="col" class="px-3 font-normal">Reply</th>
            <th scope="col" class="w-[28%] px-3 font-normal"><span class="sr-only">Note</span></th>
            <th scope="col" class="w-[92px] pr-6 pl-3 font-normal">Cost</th>
          </tr>
        </thead>
        <tbody>
          <!-- Phones: the same cells stack into a card. -->
          <tr
            v-for="{ r, mark: m } in rows"
            :key="r.id"
            class="group relative h-11 border-b border-line transition-colors max-md:grid max-md:h-auto max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:gap-y-1 max-md:px-4 max-md:py-3"
            :class="r.type === 'run' ? 'hover:bg-raised' : ''"
          >
            <td class="tnum truncate text-fg-2 max-md:order-2 max-md:text-cap max-md:text-fg-3 md:pr-3 md:pl-6">{{ time(r) }}</td>
            <td class="truncate font-medium text-fg max-md:order-1 md:px-3">
              <RouterLink v-if="linkOf(r) && r.type === 'run'" :to="linkOf(r)!" class="outline-offset-[-2px] after:absolute after:inset-0" v-bind="hover.bind(r)" @click="app.selectPage(pageId)">{{ r.who }}</RouterLink>
              <template v-else>{{ r.who }}</template>
            </td>
            <td class="truncate text-fg-2 max-md:hidden md:px-3">{{ r.step }}</td>
            <td class="truncate text-fg max-md:order-3 max-md:col-span-2 md:px-3" :class="{ 'max-md:hidden': !r.reply }">{{ r.reply }}</td>
            <td class="max-md:order-4 max-md:col-span-2 md:px-3" :class="{ 'max-md:hidden': !m }">
              <span v-if="m" class="flex items-center gap-1.5" :class="TONE[m.tone]"><Icon v-if="m.tone !== 'quiet'" name="alert" :size="14" /><span class="truncate max-md:whitespace-normal" :title="m.text">{{ m.text }}</span></span>
            </td>
            <td class="tnum text-fg-2 max-md:hidden md:pr-6 md:pl-3">
              {{ r.type === "run" ? replyCost(r.costUsd) : "" }}
              <!-- Over the row's own link, and only while the row is in use. -->
              <RouterLink
                v-if="r.type === 'run'"
                :to="{ name: 'automation-run', params: { pageId, runId: r.id } }"
                class="absolute inset-y-0 right-0 z-10 flex items-center bg-raised px-6 font-medium text-accent opacity-0 outline-offset-[-2px] group-hover:opacity-100 hover:underline focus-visible:opacity-100 max-lg:hidden"
                :aria-label="`See the workflow for ${r.who}, ${time(r)}`"
                >See the workflow</RouterLink
              >
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer v-if="data?.total" class="tnum flex min-h-8 items-center gap-3 border-t border-line px-4 py-1 text-cap text-fg-3 md:px-6">
      <span class="min-w-0 flex-1">{{ summary }}</span>
      <span class="shrink-0">{{ from }} to {{ to }} of {{ data.total }}</span>
      <template v-if="data.total > data.pageSize">
        <button type="button" class="btn btn-ghost size-7 p-0 max-md:size-11" aria-label="Newer" :disabled="!page || loading" @click="go(-1)"><Icon name="chevron-left" /></button>
        <button type="button" class="btn btn-ghost size-7 p-0 max-md:size-11" aria-label="Older" :disabled="to >= data.total || loading" @click="go(1)"><Icon name="chevron-right" /></button>
      </template>
    </footer>
    <ActivityCard :row="hover.item.value" :anchor="hover.anchor.value" :open="hover.open.value" />
  </div>
</template>
