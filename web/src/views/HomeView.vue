<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { api, type Dashboard } from "../api";
import Icon from "../components/Icon.vue";
import PostList from "../components/PostList.vue";
import AiStatus from "../components/AiStatus.vue";
import ContributorsBand from "../components/ContributorsBand.vue";
import HomeTabs from "../components/home/HomeTabs.vue";
import YouTubeBand from "../components/home/YouTubeBand.vue";
import EarningsPane from "../components/home/EarningsPane.vue";
import PageDataPane from "../components/home/PageDataPane.vue";
import FacebookIcon from "../components/FacebookIcon.vue";
import { useAiJob } from "../composables/useAiJob";
import HomeSkeleton from "../components/skeletons/HomeSkeleton.vue";
import StrategyBones from "../components/skeletons/StrategyBones.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { ago, money, num, pct, shortDay } from "../format";
import AiKeyNotice from "../components/AiKeyNotice.vue";
import { useAiReady } from "../lib/aiReady";
import { useAppStore } from "../stores/app";
import EmptyState from "../components/EmptyState.vue";
import NoPage from "../components/NoPage.vue";

const store = useAppStore();
const route = useRoute();
/**
 * Home's tabs. Earnings, Content plan and Audience are the super admin's and have their own addresses (/earnings,
 * /plan and /audience); everyone else sees the Overview alone. Phones reach Earnings from its figure in the band.
 */
const tab = computed(() =>
  !store.isOwner ? "overview" : route.name === "earnings" ? "earnings" : route.name === "page-data" ? "plan" : route.name === "audience" ? "audience" : "overview",
);
/** The counts beside the tabs, known once the Content plan or Audience tab has loaded for this Page. */
const tabCounts = ref<{ ideas: number; audience: number } | null>(null);
watch(
  () => store.selectedPage?.id,
  () => (tabCounts.value = null),
);
const aiReady = useAiReady("text");
const data = ref<Dashboard | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const strategyBusy = ref(false);
/** The written strategy, and its height when a refresh began, so the placeholders take up the same room. */
const strategyList = ref<HTMLElement | null>(null);
const strategyHeight = ref(0);
const syncBusy = ref(false);
// Also while the app is still fetching its Pages on first load.
const skeleton = useSkeleton(() => loading.value || !store.batchesLoaded);

async function load() {
  const id = store.selectedPage?.id;
  if (!id) {
    data.value = null;
    return;
  }
  loading.value = !data.value || data.value.page.id !== id;
  try {
    data.value = await api.dashboard(id);
    error.value = null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}
watch(() => store.selectedPage?.id, load, { immediate: true });
watch(() => store.selectedPage?.lastSyncedAt, load);

/**
 * One press syncs the Page part by part (Figma 94 B), so the line under the name can say which part is running and a
 * part that fails is tried again alone. Sync only reads from Facebook.
 */
type SyncPart = "page" | "earnings";
const SYNCING: Record<SyncPart, string> = { page: "Syncing Page posts and numbers…", earnings: "Syncing Facebook earnings…" };
const syncStep = ref<{ part: SyncPart; n: number; of: number } | null>(null);
/** The earnings part of the last press failed while the rest was kept. */
const earningsFailed = ref(false);
watch(
  () => store.selectedPage?.id,
  () => (earningsFailed.value = false),
);

async function sync(only?: SyncPart) {
  if (!data.value || syncBusy.value) return;
  const id = data.value.page.id;
  const parts: SyncPart[] = only ? [only] : ["page", "earnings"];
  syncBusy.value = true;
  earningsFailed.value = false;
  error.value = null;
  let failed: string | null = null;
  try {
    for (const [i, part] of parts.entries()) {
      syncStep.value = { part, n: i + 1, of: parts.length };
      try {
        const done = await api.sync(id, part);
        if (part === "earnings" && done.problems.length) earningsFailed.value = true;
      } catch (e) {
        if (part === "earnings") earningsFailed.value = true;
        else {
          // Without the Page itself there is nothing to read earnings with.
          failed = e instanceof Error ? e.message : String(e);
          break;
        }
      }
    }
  } finally {
    syncStep.value = null;
    syncBusy.value = false;
    await Promise.all([load(), store.refresh()]);
    if (failed) error.value = failed;
  }
}

/** What the last sync read and when, for the card behind the line. Only worth a card once there is more than one part. */
const syncParts = computed(() => {
  const d = data.value;
  if (!d?.earnings?.syncedAt || !d.page.lastSyncedAt) return [];
  const e = d.earnings;
  const earned = e.state === "denied" ? "Earnings, not shared" : e.through ? `Earnings, to ${shortDay(e.through)}` : "Earnings";
  return [
    { label: "Page posts and numbers", at: d.page.lastSyncedAt },
    { label: earned, at: e.syncedAt! },
  ];
});
/** Something about the last sync needs a look: the line turns amber and says what, with the one thing to do. */
const syncTrouble = computed(() => (earningsFailed.value ? "failed" : data.value?.earnings?.state === "denied" ? "denied" : null));

// AI at work: the activity line under the heading, in the order the request does the work.
const strategyJob = reactive(useAiJob());

async function makeStrategy() {
  if (!data.value) return;
  strategyHeight.value = strategyList.value?.offsetHeight ?? 0;
  strategyBusy.value = true;
  const n = data.value.postsWithInsights;
  strategyJob.start([`Reading your last ${n} posts…`, "Looking for what worked…", "Comparing times and formats…", "Drafting the strategy…"]);
  try {
    data.value.strategy = await api.strategy(data.value.page.id);
    strategyJob.done("Strategy ready");
  } catch (e) {
    strategyJob.fail(e instanceof Error ? e.message : String(e));
  } finally {
    strategyBusy.value = false;
  }
}

const minPosts = computed(() => store.me?.app.minPostsForStrategy ?? 10);
const enoughHistory = computed(() => (data.value?.postsWithInsights ?? 0) >= minPosts.value);
const missingThumbs = computed(() => store.newBatches.filter((b) => !b.thumbPath).length);

/** The Facebook band (Figma 94 A): the figure leads, what it counts sits below with its change. The band's heading says "Last 28 days" once. */
const stats = computed(() => {
  const d = data.value;
  if (!d) return [];
  const change = (c: number | null) => ({ change: pct(c) ?? "", up: (c ?? 0) >= 0 });
  const gained = d.followers?.newFollows.value;
  const out: { label: string; value: string; change: string; up: boolean; link?: boolean }[] = [
    { label: "Followers", value: num(d.followers?.value ?? null), change: gained ? `+${num(gained)}` : "", up: true },
    { label: "Reach", value: num(d.reach.value), ...change(d.reach.change) },
    { label: "Views", value: num(d.views.value), ...change(d.views.change) },
    { label: "Engagements", value: num(d.engagements.value), ...change(d.engagements.change) },
  ];
  // Only where there is an amount: a Page outside Content Monetization keeps its four figures.
  const e = d.earnings;
  if (e && e.value !== null) out.push({ label: "Estimated earnings", value: money(e.value, e.currency), ...change(e.change), link: true });
  return out;
});

const bars = computed(() => {
  const pts = data.value?.series.points ?? [];
  const max = Math.max(1, ...pts.map((p) => p.value));
  return pts.map((p) => ({ ...p, h: Math.max(2, (p.value / max) * 100) }));
});

const confidenceLabel = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" } as const;
</script>

<template>
  <!-- No Page connected -->
  <template v-if="store.batchesLoaded && !store.selectedPage && store.me">
    <h1 class="text-page font-semibold">Home</h1>
    <NoPage />
  </template>

  <template v-else-if="skeleton || data">
    <!-- The heading stays above every tab; the Overview's skeleton brings the tab row with it. -->
    <HomeSkeleton v-if="skeleton" :overview="tab === 'overview'" />
    <div v-else-if="data" class="fade-in">
      <header class="mb-6 flex items-end gap-3 max-md:mb-4 max-md:items-center">
        <div class="min-w-0 flex-1">
          <h1 class="text-page font-semibold text-balance">{{ data.page.name }}</h1>
          <!-- One line for the sync: the part it is on, or when it last ran and anything that needs a look. -->
          <div class="group/sync relative mt-1 flex min-h-[18px] flex-wrap items-center gap-x-1.5 text-small text-fg-3" aria-live="polite">
            <template v-if="syncBusy">
              <Icon name="refresh" :size="14" class="animate-spin text-accent" />
              <span class="text-fg-2">{{ syncStep ? SYNCING[syncStep.part] : "Syncing…" }}</span>
              <span v-if="syncStep && syncStep.of > 1" class="tnum text-cap">{{ syncStep.n }} of {{ syncStep.of }}</span>
            </template>
            <template v-else-if="data.page.lastSyncedAt || data.postCount">
              <Icon v-if="syncTrouble" name="alert" :size="14" class="text-warn" />
              <span
                :tabindex="syncParts.length ? 0 : undefined"
                :aria-describedby="syncParts.length ? 'sync-parts' : undefined"
                class="rounded-sm outline-offset-2"
                :class="{ 'text-warn': syncTrouble }"
              >
                Synced {{ ago(data.page.lastSyncedAt) }}<template v-if="syncTrouble === 'failed'"> · Earnings couldn’t be read</template
                ><template v-else-if="syncTrouble === 'denied'"> · Earnings need access</template>
              </span>
              <button v-if="syncTrouble === 'failed'" type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="sync('earnings')">Try again</button>
              <RouterLink v-else-if="syncTrouble === 'denied'" :to="`/settings/pages/${data.page.id}`" class="font-medium text-accent hover:underline max-md:inline-flex max-md:min-h-[44px] max-md:items-center"
                >Reconnect</RouterLink
              >
              <!-- Each part and when it was last read, on hover or focus. Below the line: the header is at the top of the page. -->
              <div
                v-if="syncParts.length"
                id="sync-parts"
                role="tooltip"
                class="invisible absolute top-full left-0 z-30 mt-2 w-[min(400px,calc(100vw-2rem))] rounded-lg border border-line-strong bg-raised px-4 py-1.5 opacity-0 shadow-[0_12px_32px_rgb(0_0_0/0.45)] transition-opacity duration-150 group-focus-within/sync:visible group-focus-within/sync:opacity-100 group-hover/sync:visible group-hover/sync:opacity-100"
              >
                <p v-for="part in syncParts" :key="part.label" class="flex items-center gap-2.5 py-2 text-small text-fg">
                  <span class="flex w-[18px] justify-center"><FacebookIcon /></span>
                  <span class="min-w-0 flex-1 truncate">{{ part.label }}</span>
                  <span class="tnum text-cap text-fg-3">{{ ago(part.at) }}</span>
                </p>
              </div>
            </template>
            <template v-else>Not synced yet</template>
          </div>
        </div>
        <button v-if="store.isOwner && data.page.connected" class="btn btn-secondary max-md:w-11 max-md:px-0" :disabled="syncBusy" @click="sync()">
          <Icon name="refresh" :size="18" :class="{ 'animate-spin': syncBusy }" /> <span class="max-md:sr-only">{{ syncBusy ? "Syncing…" : "Sync now" }}</span>
        </button>
      </header>

      <p v-if="error" role="alert" class="notice notice-bad mb-4">{{ error }}</p>
      <details v-if="data.page.syncError" class="notice notice-warn mb-4">
        <summary class="cursor-pointer">Some Facebook data could not be read</summary>
        <pre class="mt-2 font-sans whitespace-pre-wrap text-fg-2">{{ data.page.syncError }}</pre>
      </details>

      <template v-if="tab === 'overview'">
        <HomeTabs v-if="store.isOwner" :ideas="tabCounts?.ideas" :audience="tabCounts?.audience" />

        <!-- New batches notice -->
        <RouterLink
          v-if="store.isOwner && store.newBatches.length"
          to="/content"
          class="mb-6 flex items-center gap-3 rounded-lg border border-accent/30 bg-accent-soft px-4 py-3 hover:border-accent/60 max-md:mb-3 max-md:rounded-[14px]"
        >
          <Icon name="film" :size="18" class="text-accent" />
          <span class="flex-1 text-body">
            <strong class="font-semibold">{{ store.newBatches.length }} new {{ store.newBatches.length === 1 ? "movie" : "movies" }}</strong> waiting for review
            <span v-if="missingThumbs" class="text-fg-2"> · {{ missingThumbs }} without a thumbnail</span>
          </span>
          <span class="text-small font-medium text-accent max-md:hidden">Review uploads</span>
          <Icon name="chevron-right" class="text-accent" />
        </RouterLink>

        <!-- Never synced: one empty state in place of a page of dashes. -->
        <EmptyState v-if="!data.page.lastSyncedAt && !data.postCount" graphic="numbers" title="No numbers yet" text="Followers, reach and views appear after the first sync.">
          <button v-if="store.isOwner && data.page.connected" type="button" class="btn btn-secondary max-md:h-11" :disabled="syncBusy" @click="sync()">{{ syncBusy ? "Syncing…" : "Sync now" }}</button>
        </EmptyState>

        <template v-else>
        <!-- Stat band -->
        <section aria-labelledby="fb-band-h" class="panel mb-6 overflow-hidden max-md:mb-3">
          <div class="flex items-center gap-2 border-b border-line px-5 py-2.5 max-md:px-4">
            <FacebookIcon />
            <h2 id="fb-band-h" class="flex-1 text-small font-medium">Facebook</h2>
            <span class="text-cap text-fg-3">Last 28 days</span>
          </div>
          <!-- The lines between figures are the grid's gaps, so they hold in every arrangement. Five in a row need a wide screen; below that the earnings take a row of their own. -->
          <div class="grid grid-cols-2 gap-px bg-line" :class="stats.length > 4 ? 'lg:grid-cols-4 xl:grid-cols-5' : 'lg:grid-cols-4'">
            <component
              :is="s.link ? RouterLink : 'div'"
              v-for="s in stats"
              :key="s.label"
              v-bind="s.link ? { to: { name: 'earnings' } } : {}"
              class="flex min-w-0 items-center gap-3 bg-surface px-5 py-4 max-md:px-4 max-md:py-3"
              :class="s.link ? 'hover:bg-raised max-lg:col-span-2 lg:max-xl:col-span-4' : ''"
            >
              <div class="min-w-0 flex-1">
                <p class="tnum truncate text-stat font-semibold">{{ s.value }}</p>
                <p class="mt-1 flex items-baseline justify-between gap-2 text-cap text-fg-3">
                  <span class="truncate">{{ s.label }}</span>
                  <span v-if="s.change" class="tnum font-medium" :class="s.up ? 'text-ok' : 'text-bad'">{{ s.change }}</span>
                </p>
              </div>
              <Icon v-if="s.link" name="chevron-right" class="shrink-0 text-fg-3 xl:hidden" />
            </component>
          </div>
        </section>

        <!-- The channel's numbers under the Page's: super admin only, and only on a Page with a channel. -->
        <YouTubeBand v-if="store.isOwner && store.selectedPage?.youtube" :page-id="store.selectedPage.id" :channel="store.selectedPage.youtube" class="mb-6 max-md:mb-3" />

        <ContributorsBand v-if="store.isOwner && data.contributors?.length" :people="data.contributors" class="mb-6 max-md:mb-3" />

        <!-- Strategy (desktop only: phones keep Home to the numbers) -->
        <section class="panel mb-6 p-5 max-md:hidden" aria-labelledby="strategy-h">
          <div class="mb-4 flex min-h-[32px] items-center gap-3">
            <h2 id="strategy-h" class="flex flex-1 items-center gap-2 text-section font-semibold whitespace-nowrap">
              <Icon name="sparkles" class="text-accent" /> Strategy for this week
            </h2>
            <!-- The AI's activity sits beside the button, where the line about the last strategy is, so nothing below moves. -->
            <AiStatus
              v-if="strategyJob.state"
              class="max-w-[60%]"
              :state="strategyJob.state"
              :steps="strategyJob.steps"
              :label="strategyJob.label"
              :started-at="strategyJob.startedAt"
              @retry="makeStrategy"
            />
            <span v-else-if="data.strategy" class="min-w-0 truncate text-cap text-fg-3">
              From {{ data.strategy.postCount }} posts · {{ ago(data.strategy.generatedAt) }} · {{ data.strategy.provider }}
            </span>
            <button v-if="enoughHistory && store.isOwner && aiReady" class="btn btn-secondary shrink-0" :disabled="strategyBusy" @click="makeStrategy">
              <Icon name="sparkles" />
              {{ data.strategy ? "Refresh" : "Generate strategy" }}
            </button>
          </div>

          <div v-if="!enoughHistory" class="flex items-start gap-3 rounded-md bg-raised px-4 py-3">
            <Icon name="chart" :size="18" class="mt-0.5 text-fg-3" />
            <div>
              <p class="text-body font-medium">Not enough history yet</p>
              <p class="mt-0.5 text-small text-fg-2">
                Recommendations need {{ minPosts }} posts with insights; this Page has {{ data.postsWithInsights }}. Until then, posting times use labelled
                defaults.
              </p>
            </div>
          </div>
          <StrategyBones v-else-if="strategyBusy" ai :count="data.strategy?.items.length ?? 4" :min-height="strategyHeight" />
          <AiKeyNotice v-else-if="!data.strategy && !aiReady" to="get a weekly strategy from AI" />
          <p v-else-if="!data.strategy" class="text-small text-fg-2">
            Generate a strategy to get recommendations drawn from this Page's own posts. Each one cites the numbers behind it.
          </p>
          <ol v-else ref="strategyList" :key="data.strategy.generatedAt" class="ai-reveal grid gap-3 md:grid-cols-2">
            <li v-for="(item, i) in data.strategy.items" :key="i" class="rounded-md border border-line bg-raised p-4">
              <p class="text-body font-semibold">{{ item.title }}</p>
              <p class="mt-1 text-small text-fg-2">{{ item.detail }}</p>
              <p class="mt-3 flex items-start gap-1.5 text-cap text-fg-3">
                <Icon name="chart" :size="14" class="mt-px" /><span>{{ item.evidence }}</span>
              </p>
              <p class="mt-2 text-cap" :class="item.confidence === 'high' ? 'text-ok' : item.confidence === 'medium' ? 'text-fg-2' : 'text-warn'">
                {{ confidenceLabel[item.confidence] }}
              </p>
            </li>
          </ol>
        </section>

        <div class="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <!-- Daily series -->
          <section class="panel p-5" aria-labelledby="series-h">
            <h2 id="series-h" class="mb-4 text-section font-semibold">{{ data.series.metric === "reach" ? "Reach" : "Views" }} by day</h2>
            <div v-if="bars.length" class="flex h-[160px] items-end gap-[3px]" role="img" :aria-label="`Daily ${data.series.metric} for the last 28 days`">
              <div v-for="b in bars" :key="b.day" class="group relative flex-1 rounded-t-sm bg-accent/70 hover:bg-accent" :style="{ height: `${b.h}%` }">
                <span
                  class="tnum pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded bg-raised px-1.5 py-0.5 text-cap whitespace-nowrap shadow-lg ring-1 ring-line-strong group-hover:block"
                  >{{ b.day.slice(5) }} · {{ num(b.value) }}</span
                >
              </div>
            </div>
            <EmptyState v-else small graphic="numbers" title="No daily numbers yet" text="They arrive with the next sync." />
            <div v-if="bars.length" class="tnum mt-2 flex justify-between text-cap text-fg-3">
              <span>{{ bars[0]?.day.slice(5) }}</span><span>{{ bars.at(-1)?.day.slice(5) }}</span>
            </div>
          </section>

          <!-- Heatmap -->
          <section class="panel p-5" aria-labelledby="heat-h">
            <h2 id="heat-h" class="text-section font-semibold">Best times to post</h2>
            <p class="mb-4 text-cap text-fg-3">Average views vs your median post, by local time</p>
            <table class="tnum w-full border-separate border-spacing-[3px] text-cap">
              <thead>
                <tr>
                  <th class="w-10" />
                  <th v-for="b in data.heatmap.blocks" :key="b" scope="col" class="font-normal text-fg-3">{{ b }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, d) in data.heatmap.cells" :key="d">
                  <th scope="row" class="pr-1 text-left font-normal text-fg-3">{{ data.heatmap.weekdays[d] }}</th>
                  <td
                    v-for="(c, bi) in row"
                    :key="bi"
                    class="h-6 rounded-sm text-center"
                    :class="c.posts ? 'text-fg' : 'bg-raised'"
                    :style="c.posts && c.lift !== null ? { background: `rgb(122 178 255 / ${Math.min(0.9, 0.12 + c.lift * 0.3)})` } : undefined"
                    :title="c.posts ? `${c.posts} posts · ${c.lift?.toFixed(1)}× median` : 'No posts'"
                  >
                    <span class="sr-only">{{ c.posts ? `${c.lift?.toFixed(1)} times median, ${c.posts} posts` : "no posts" }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>

        <!-- Videos: best performers beside the newest -->
        <div class="mt-6 grid gap-6 lg:grid-cols-2">
          <section class="panel min-w-0 p-5" aria-labelledby="top-h">
            <h2 id="top-h" class="text-section font-semibold">Top videos</h2>
            <p class="mb-2 text-cap text-fg-3">Most views, last 60 days</p>
            <PostList :posts="data.topPosts" empty="No posts with insights yet." />
          </section>
          <section class="panel min-w-0 p-5" aria-labelledby="latest-h">
            <h2 id="latest-h" class="text-section font-semibold">Latest videos</h2>
            <p class="mb-2 text-cap text-fg-3">Newest first</p>
            <PostList :posts="data.latestPosts ?? []" empty="No posts yet. Sync to fetch them." />
          </section>
        </div>
        </template>
      </template>
    </div>

    <EarningsPane v-if="tab === 'earnings'" :ideas="tabCounts?.ideas" :audience="tabCounts?.audience" :synced-at="data?.earnings?.syncedAt" />
    <!-- Content plan and Audience share one pane, so moving between them loads nothing again. -->
    <PageDataPane v-else-if="tab !== 'overview'" :tab="tab" @counts="tabCounts = $event" />
  </template>

  <p v-else-if="error" role="alert" class="notice notice-bad">{{ error }}</p>
</template>
