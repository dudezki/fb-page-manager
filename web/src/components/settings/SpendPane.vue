<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import Drawer from "../Drawer.vue";
import Icon from "../Icon.vue";
import Dropdown from "../Dropdown.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import SpendSkeleton from "../skeletons/SpendSkeleton.vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { tokenCount, usd, when } from "../../format";
import { spendApi, type SpendDay, type SpendFeature, type SpendGroup, type SpendGroupBy, type SpendReport, type SpendRequest, type SpendTokens } from "../../lib/spendApi";
import { useAppStore } from "../../stores/app";
import AiBudgetForm from "./AiBudgetForm.vue";
import EmptyState from "../EmptyState.vue";

const store = useAppStore();

/** A fixed colour each, the same in the chart and the table: photos blue, video and movies purple, text orange. */
const FEATURES: { key: SpendFeature; label: string; unit: [string, string]; shade: string }[] = [
  { key: "photo", label: "Photos", unit: ["image", "images"], shade: "bg-accent" },
  { key: "motion", label: "Motion videos", unit: ["video", "videos"], shade: "bg-chart-motion" },
  { key: "text", label: "Captions and ideas", unit: ["request", "requests"], shade: "bg-chart-text" },
  { key: "artwork", label: "Movie artwork", unit: ["image", "images"], shade: "bg-chart-artwork" },
];
const feature = (k: string) => FEATURES.find((f) => f.key === k);

const month = ref("");
const pageId = ref("");
const by = ref<SpendGroupBy>("feature");
const report = ref<SpendReport | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const skeleton = useSkeleton(() => loading.value && !report.value);
let running: AbortController | null = null;

async function load() {
  running?.abort();
  const mine = (running = new AbortController());
  loading.value = true;
  error.value = null;
  try {
    const r = await spendApi.report({ month: month.value || null, pageId: pageId.value || null, by: by.value }, mine.signal);
    if (mine.signal.aborted) return;
    report.value = r;
  } catch (e) {
    if (mine.signal.aborted) return;
    error.value = e instanceof Error ? e.message : String(e);
    report.value = null;
  } finally {
    if (running === mine) loading.value = false;
  }
}
watch([month, pageId, by], load, { immediate: true });
onBeforeUnmount(() => running?.abort());

const monthName = (m: string, o: Intl.DateTimeFormatOptions = { month: "long", year: "numeric" }) => {
  const [y, n] = m.split("-").map(Number) as [number, number];
  return new Date(y, n - 1, 1).toLocaleDateString(undefined, o);
};
const months = computed(() => {
  const r = report.value;
  if (!r) return [{ value: month.value, label: month.value ? monthName(month.value) : "This month" }];
  const out: { value: string; label: string }[] = [];
  let [y, n] = r.currentMonth.split("-").map(Number) as [number, number];
  for (let i = 0; i < 60; i++) {
    const v = `${y}-${String(n).padStart(2, "0")}`;
    // The current month is the empty value, so the page moves on by itself when the month turns.
    out.push({ value: v === r.currentMonth ? "" : v, label: monthName(v) });
    if (v <= r.firstMonth) break;
    if (--n === 0) [y, n] = [y - 1, 12];
  }
  return out;
});
const pages = computed(() => [{ value: "", label: "All Pages" }, ...store.pages.map((p) => ({ value: p.id, label: p.name }))]);
const GROUPS = [
  { value: "feature", label: "By feature" },
  { value: "page", label: "By Page" },
  { value: "person", label: "By person" },
  { value: "model", label: "By model" },
] as const;

const thisMonth = computed(() => !!report.value && report.value.month === report.value.currentMonth);
/** The budget covers every Page in the current month, so it only shows against that same total. */
const budget = computed(() => (thisMonth.value && !pageId.value ? report.value!.budget : null));
const usedPct = computed(() => (budget.value && budget.value.budgetUsd > 0 ? Math.round((budget.value.spentUsd / budget.value.budgetUsd) * 100) : 0));
const barColour = computed(() => ({ over: "bg-bad", warn: "bg-warn", ok: "bg-fg-2", none: "bg-fg-2" })[budget.value?.level ?? "ok"]);
/** What the budget level means right now, beside the bar. Null while spend is within budget. */
const budgetNote = computed(() => {
  const b = budget.value;
  if (b?.level === "warn") return "Near your limit";
  if (b?.level !== "over") return null;
  if (b.whenOver === "warn") return "Over budget, AI still running";
  const [y, n] = report.value!.month.split("-").map(Number) as [number, number];
  return `AI paused until ${new Date(y, n, 1).toLocaleDateString(undefined, { day: "numeric", month: "long" })}`;
});
const lastDay = computed(() => {
  const [y, n] = report.value!.month.split("-").map(Number) as [number, number];
  return new Date(y, n, 0).toLocaleDateString(undefined, { day: "numeric", month: "short" });
});

// ---- Chart: cost by feature, or tokens in and out ----
const TOKEN_SERIES = [
  { key: "tokensIn", label: "In", legend: "In: what the AI read", shade: "bg-token-in" },
  { key: "tokensOut", label: "Out", legend: "Out: what it wrote", shade: "bg-token-out" },
] as const;
const CHARTS = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
] as const;
const chosenChart = ref<"cost" | "tokens">("cost");
/** A month without tokens has no switch, so it shows cost whatever was picked before. */
const chart = computed(() => (report.value?.tokens ? chosenChart.value : "cost"));
const series = computed(() => (chart.value === "tokens" ? TOKEN_SERIES : FEATURES.map((f) => ({ ...f, legend: f.label }))));
const amount = (n: number) => (chart.value === "tokens" ? tokenCount(n) : usd(n));
const dayTotal = (d: SpendDay) => series.value.reduce((s, f) => s + d[f.key], 0);
const top = computed(() => Math.max(0.01, ...(report.value?.days ?? []).map(dayTotal)));

const tokenSum = (t: SpendTokens) => tokenCount(t.in + t.out);
const inOut = (t: SpendTokens) => `${tokenCount(t.in)} in · ${tokenCount(t.out)} out`;
const byTheSecond = (g: SpendGroup) => by.value === "feature" && g.key === "motion";
const noTokens = (g: SpendGroup) => (byTheSecond(g) ? "Billed by the second" : "No tokens");
const dayName = (d: number) => {
  const [y, n] = report.value!.month.split("-").map(Number) as [number, number];
  return new Date(y, n - 1, d).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
};

const label = (g: SpendGroup) =>
  by.value === "feature" ? (feature(g.key)?.label ?? g.key) : (g.label ?? (by.value === "page" ? "No Page, or a deleted one" : "Not recorded"));
const made = (g: SpendGroup) => {
  const unit = by.value === "feature" ? (feature(g.key)?.unit ?? ["request", "requests"]) : ["request", "requests"];
  return `${g.n.toLocaleString()} ${g.n === 1 ? unit[0] : unit[1]}`;
};

/** The Tokens column only exists in a month that has some. */
const columns = computed(() => (report.value?.tokens ? "md:grid-cols-[minmax(0,1fr)_140px_140px_64px_80px]" : "md:grid-cols-[minmax(0,1fr)_160px_72px_88px]"));

// ---- One row's requests ----
const opened = ref<SpendGroup | null>(null);
const list = ref<{ requests: SpendRequest[]; more: boolean } | null>(null);
const listError = ref<string | null>(null);
const listSkeleton = useSkeleton(() => !!opened.value && !list.value && !listError.value);
let listRun: AbortController | null = null;
async function openRow(g: SpendGroup) {
  opened.value = g;
  list.value = null;
  listError.value = null;
  listRun?.abort();
  const mine = (listRun = new AbortController());
  try {
    const r = await spendApi.requests({ month: report.value!.month, pageId: pageId.value || null, by: by.value, key: g.key }, mine.signal);
    if (!mine.signal.aborted) list.value = r;
  } catch (e) {
    if (!mine.signal.aborted) listError.value = e instanceof Error ? e.message : String(e);
  }
}
function closeRow() {
  listRun?.abort();
  opened.value = null;
}
onBeforeUnmount(() => listRun?.abort());
const detail = (r: SpendRequest) => [r.model.split("/").pop(), when(r.at), pageId.value || by.value === "page" ? null : r.page, r.person].filter(Boolean).join(" · ");
</script>

<template>
  <header class="mb-4 flex flex-wrap items-center justify-between gap-3">
    <h2 class="text-section font-semibold">AI spend and budget</h2>
    <div class="flex min-w-0 divide-x divide-line-strong rounded-md border border-line-strong">
      <Dropdown v-model="month" :options="months" label="Month" grouped />
      <Dropdown v-model="pageId" :options="pages" label="Page" grouped />
    </div>
  </header>

  <SpendSkeleton v-if="skeleton" />
  <template v-else-if="error">
    <p role="alert" class="flex items-center gap-3 border-y border-line py-6 text-small text-fg-2">
      Couldn't load AI spend.
      <button type="button" class="font-medium text-accent hover:underline" @click="load">Try again</button>
    </p>
    <!-- The budget is the app's own setting, so it can still be changed while the spend report is out. -->
    <AiBudgetForm v-if="store.aiBudget" :budget="store.aiBudget" class="border-b border-line px-4 py-3.5" @saved="load" />
  </template>

  <div v-else-if="report" class="fade-in transition-opacity" :class="{ 'opacity-60': loading }" :aria-busy="loading">
    <section aria-label="Total" class="border-y border-line">
      <dl class="grid divide-line max-md:divide-y md:auto-cols-fr md:grid-flow-col md:divide-x">
        <div class="flex flex-col-reverse px-4 py-3.5">
          <dt class="text-cap text-fg-2">
            spent {{ thisMonth ? "this month" : `in ${monthName(report.month)}` }}
            <span class="tnum ml-1.5 text-fg-3">{{ report.requests.toLocaleString() }} {{ report.requests === 1 ? "request" : "requests" }}</span>
          </dt>
          <dd class="tnum text-stat font-semibold">{{ usd(report.totalUsd) }}</dd>
        </div>
        <!-- Phones: the budget line below says the same. -->
        <div v-if="budget && budget.level !== 'none'" class="flex flex-col-reverse px-4 py-3.5 max-md:hidden">
          <dt class="text-cap text-fg-2">of the {{ usd(budget.budgetUsd) }} budget</dt>
          <dd class="tnum text-stat font-semibold" :class="{ 'text-warn': budget.level === 'warn', 'text-bad': budget.level === 'over' }">{{ usedPct }}%</dd>
        </div>
        <div v-if="thisMonth && report.creditUsd !== null" class="flex flex-col-reverse px-4 py-3.5">
          <dt class="text-cap text-fg-2">credit left on the gateway</dt>
          <dd class="tnum text-stat font-semibold">{{ usd(report.creditUsd) }}</dd>
        </div>
        <div v-if="report.tokens" class="flex flex-col-reverse px-4 py-3.5">
          <dt class="text-cap text-fg-2">tokens <span class="tnum ml-1.5 text-fg-3">{{ inOut(report.tokens) }}</span></dt>
          <dd class="tnum text-stat font-semibold">{{ tokenSum(report.tokens) }}</dd>
        </div>
      </dl>
      <div v-if="budget && budget.level !== 'none'" class="border-t border-line px-4 py-3.5">
        <p class="tnum flex flex-wrap justify-between gap-x-3 text-small font-medium">
          {{ usd(budget.spentUsd) }} of {{ usd(budget.budgetUsd) }} this month
          <span v-if="budgetNote" class="flex items-center gap-1.5 text-cap" :class="budget.level === 'over' ? 'text-bad' : 'text-warn'"><Icon name="alert" :size="14" /> {{ budgetNote }}</span>
          <span v-else-if="report.paceUsd !== null" class="text-cap font-normal text-fg-3">On pace for about {{ usd(report.paceUsd) }} by {{ lastDay }}</span>
        </p>
        <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="Budget used" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="Math.min(100, usedPct)">
          <div class="h-full rounded-full" :class="barColour" :style="{ width: `${Math.min(100, usedPct)}%` }"></div>
        </div>
      </div>
      <AiBudgetForm :budget="report.budget" class="border-t border-line px-4 py-3.5" @saved="load" />
    </section>

    <p v-if="report.unpriced" class="px-4 pt-3 text-cap text-fg-3">
      {{ report.unpriced }} {{ report.unpriced === 1 ? "request has" : "requests have" }} no cost: the provider did not report one. {{ report.unpriced === 1 ? "It counts" : "They count" }} as $0.
    </p>

    <EmptyState
      v-if="!report.requests"
      graphic="numbers"
      :title="`No AI spend in ${monthName(report.month)}${thisMonth ? ' yet' : ''}`"
      :text="thisMonth ? 'Each image, video and caption you generate adds its cost here.' : undefined"
    />

    <template v-else>
      <section aria-labelledby="day-h" class="mt-7 max-md:hidden">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h2 id="day-h" class="text-section font-semibold">By day</h2>
          <div v-if="report.tokens" role="group" aria-label="Chart shows" class="flex divide-x divide-line-strong overflow-hidden rounded-md border border-line-strong">
            <button
              v-for="c in CHARTS"
              :key="c.value"
              type="button"
              class="h-8 px-3 text-cap font-medium outline-offset-[-2px] transition-colors"
              :class="chart === c.value ? 'bg-raised text-fg' : 'text-fg-2 hover:text-fg'"
              :aria-pressed="chart === c.value"
              @click="chosenChart = c.value"
            >
              {{ c.label }}
            </button>
          </div>
          <span class="flex-1" aria-hidden="true"></span>
          <span v-for="f in series" :key="f.key" class="flex items-center gap-1.5 text-cap text-fg-2"><span class="size-2.5" :class="f.shade" aria-hidden="true"></span>{{ f.legend }}</span>
        </div>
        <div class="mt-3 flex h-[212px] items-end gap-1 border-b border-line px-3 pb-1" aria-hidden="true">
          <div v-for="(d, i) in report.days" :key="d.day" class="group relative flex h-full max-w-14 min-w-0 flex-1 flex-col items-center justify-end">
            <div class="flex w-full max-w-[22px] flex-col-reverse" :class="{ 'gap-0.5': chart === 'tokens' }" :style="{ height: `${(dayTotal(d) / top) * 180}px` }">
              <template v-for="f in series" :key="f.key"><div v-if="d[f.key] > 0" :class="f.shade" :style="{ flexGrow: d[f.key] }"></div></template>
            </div>
            <span class="tnum mt-1 text-[11px] leading-4" :class="thisMonth && i === report.days.length - 1 ? 'font-semibold text-accent' : 'text-fg-3'">{{ d.day }}</span>
            <div
              v-if="dayTotal(d) > 0"
              class="pointer-events-none absolute top-0 z-10 w-48 rounded-md border border-line-strong bg-raised p-2.5 text-cap opacity-0 transition-opacity hoverable:group-hover:opacity-100"
              :class="i < report.days.length / 2 ? 'left-full' : 'right-full'"
            >
              <p class="tnum flex justify-between font-medium text-fg"><span>{{ dayName(d.day) }}</span><span>{{ amount(dayTotal(d)) }}</span></p>
              <template v-for="f in series" :key="f.key">
                <p v-if="d[f.key] > 0" class="tnum mt-1 flex items-center gap-1.5 text-fg-2"><span class="size-2 shrink-0" :class="f.shade"></span><span class="flex-1">{{ f.label }}</span><span>{{ amount(d[f.key]) }}</span></p>
              </template>
            </div>
          </div>
        </div>
        <!-- The box is what hides it: browsers let a table (and its caption) grow past sr-only's 1px. -->
        <div class="sr-only">
          <table>
            <caption>AI {{ chart === "tokens" ? "tokens" : "spend" }} by day</caption>
            <tr><th scope="col">Day</th><th v-for="f in series" :key="f.key" scope="col">{{ f.label }}</th><th scope="col">Total</th></tr>
            <template v-for="d in report.days" :key="d.day"><tr v-if="dayTotal(d) > 0"><th scope="row">{{ dayName(d.day) }}</th><td v-for="f in series" :key="f.key">{{ amount(d[f.key]) }}</td><td>{{ amount(dayTotal(d)) }}</td></tr></template>
          </table>
        </div>
      </section>

      <section aria-labelledby="where-h" class="mt-7">
        <div class="mb-2 flex items-center justify-between gap-3">
          <h2 id="where-h" class="text-section font-semibold">Where it went</h2>
          <Dropdown v-model="by" :options="GROUPS" label="Group" />
        </div>
        <div class="border-t border-line">
          <div class="grid gap-4 border-b border-line px-4 py-2 text-cap text-fg-3 max-md:hidden" :class="columns" aria-hidden="true">
            <span>{{ { feature: "Feature", page: "Page", person: "Person", model: "Model" }[by] }}</span><span>Made</span><span v-if="report.tokens" class="text-right">Tokens</span><span class="text-right">Share</span><span class="text-right">Cost</span>
          </div>
          <button
            v-for="g in report.groups"
            :key="g.key"
            type="button"
            class="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-b border-line px-4 py-2.5 text-left outline-offset-[-2px] transition-colors hover:bg-surface max-md:min-h-[56px]"
            :class="columns"
            aria-haspopup="dialog"
            @click="openRow(g)"
          >
            <span class="flex min-w-0 items-center gap-3">
              <span v-if="by === 'feature'" class="size-2.5 shrink-0" :class="feature(g.key)?.shade" aria-hidden="true"></span>
              <span class="truncate text-small font-medium max-md:text-[16px]">{{ label(g) }}</span>
            </span>
            <span class="tnum text-cap text-fg-2 max-md:order-last max-md:col-span-2">
              {{ made(g) }}<span v-if="report.tokens" class="md:hidden"> · {{ g.tokens ? `${tokenSum(g.tokens)} tokens` : noTokens(g).toLowerCase() }}</span>
            </span>
            <span v-if="report.tokens" class="tnum text-right max-md:hidden" :class="g.tokens ? 'text-small text-fg' : 'text-cap text-fg-3'">{{ g.tokens ? tokenSum(g.tokens) : noTokens(g) }}</span>
            <span class="tnum text-right text-small text-fg-2 max-md:hidden">{{ g.sharePct }}%</span>
            <span class="tnum text-right text-small font-medium max-md:text-[16px]">{{ usd(g.cost) }}</span>
          </button>
        </div>
        <p class="px-4 pt-3 text-cap text-fg-3">Counts requests made in this app only.
          <template v-if="report.tokens && report.untokened">{{ report.untokened.toLocaleString() }} of {{ report.requests.toLocaleString() }} requests reported no tokens.</template>
        </p>
      </section>
    </template>
  </div>

  <Drawer :open="!!opened" :title="opened ? `${label(opened)} · ${monthName(report!.month, { month: 'long' })}` : ''" @close="closeRow">
    <p v-if="listError" role="alert" class="text-small text-fg-2">
      Couldn't load the requests.
      <button type="button" class="ml-1 font-medium text-accent hover:underline" @click="openRow(opened!)">Try again</button>
    </p>
    <SkeletonRegion v-else-if="listSkeleton" label="Loading requests…">
      <div v-for="i in 5" :key="i" class="flex justify-between border-b border-line py-3"><span class="bone h-3.5 w-52" /><span class="bone h-3.5 w-12" /></div>
    </SkeletonRegion>
    <template v-else-if="list">
      <ul class="divide-y divide-line">
        <li v-for="r in list.requests" :key="r.id" class="flex items-center gap-3 py-2.5">
          <span class="min-w-0 flex-1">
            <span class="block truncate text-small font-medium">{{ r.what }}</span>
            <span class="tnum block text-cap break-words text-fg-3">{{ detail(r) }}</span>
          </span>
          <span class="tnum shrink-0 text-right">
            <span class="block text-small" :class="r.cost === null ? 'text-fg-3' : 'font-medium'">{{ r.cost === null ? "No cost" : usd(r.cost) }}</span>
            <span v-if="r.feature !== 'motion'" class="block text-cap" :class="r.tokens ? 'text-fg-2' : 'text-fg-3'">{{ r.tokens ? inOut(r.tokens) : "No tokens" }}</span>
          </span>
        </li>
      </ul>
      <p v-if="list.more" class="pt-3 text-cap text-fg-3">Showing the newest 200.</p>
    </template>
  </Drawer>
</template>
