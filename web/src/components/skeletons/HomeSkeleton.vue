<script setup lang="ts">
import { computed } from "vue";
import { useAppStore } from "../../stores/app";
import FacebookIcon from "../FacebookIcon.vue";
import HomeTabs from "../home/HomeTabs.vue";
import YouTubeBand from "../home/YouTubeBand.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";
import StrategyBones from "./StrategyBones.vue";

/**
 * Home while the dashboard loads. Every block has the box of the loaded one in HomeView (and ContributorsBand and
 * PostList), so nothing moves when the numbers arrive. Blocks only some people see follow what the app already knows:
 * the super admin gets the tab row and the contributors band, and the "new movies" line shows when uploads are waiting.
 * On the Content plan and Audience tabs (`overview` false) only the heading is still loading: their pane brings its
 * own tab row and bones.
 */
defineProps<{ overview: boolean }>();
const store = useAppStore();
const waiting = computed(() => store.newBatches.length);
const missingThumbs = computed(() => store.newBatches.filter((b) => !b.thumbPath).length);
// The fifth figure only where the Page has earnings (the Page list says so), so phones get its extra row from the start.
const stats = computed(() => ["Followers", "Reach", "Views", "Engagements", ...(store.selectedPage?.earns ? ["Estimated earnings"] : [])]);
const bars = [40, 62, 35, 80, 55, 90, 70, 48, 66, 100, 58, 74, 44, 85, 52, 68, 38, 76, 60, 92, 50, 72, 46, 82, 64, 56, 88, 70];
const lists = [
  { title: "Top videos", note: "Most views, last 60 days" },
  { title: "Latest videos", note: "Newest first" },
];
</script>

<template>
  <SkeletonRegion label="Loading the dashboard…">
    <header class="mb-6 flex items-end gap-3 max-md:mb-4 max-md:items-center">
      <div class="min-w-0 flex-1">
        <BoneLine :line="28" class="w-64 max-w-full" />
        <BoneLine :line="18" class="mt-1 w-72 max-w-full" />
      </div>
      <span v-if="store.isOwner && store.selectedPage?.connected" class="bone h-[32px] w-[109px] rounded-md max-md:h-[44px] max-md:w-11 max-md:rounded-[10px]" />
    </header>

    <template v-if="overview">
      <!-- Inert like the bones around them: the links come alive with the page. -->
      <HomeTabs v-if="store.isOwner" inert />

      <!-- The "new movies" line. Its words are already known, so they size the box, unseen: on phones they can wrap. -->
      <div v-if="store.isOwner && waiting" class="bone mb-6 flex items-center gap-3 rounded-lg border border-transparent px-4 py-3 max-md:mb-3 max-md:rounded-[14px]">
        <span class="size-[18px] shrink-0" />
        <span class="invisible flex-1 text-body">
          <strong class="font-semibold">{{ waiting }} new {{ waiting === 1 ? "movie" : "movies" }}</strong> waiting for review
          <span v-if="missingThumbs"> · {{ missingThumbs }} without a thumbnail</span>
        </span>
        <span class="invisible text-small font-medium max-md:hidden">Review uploads</span>
        <span class="size-4 shrink-0" />
      </div>

      <section class="panel mb-6 overflow-hidden max-md:mb-3">
        <div class="flex items-center gap-2 border-b border-line px-5 py-2.5 max-md:px-4">
          <FacebookIcon />
          <h2 class="flex-1 text-small font-medium">Facebook</h2>
          <span class="text-cap text-fg-3">Last 28 days</span>
        </div>
        <div class="grid grid-cols-2 gap-px bg-line" :class="stats.length > 4 ? 'lg:grid-cols-4 xl:grid-cols-5' : 'lg:grid-cols-4'">
          <div v-for="(s, i) in stats" :key="s" class="min-w-0 bg-surface px-5 py-4 max-md:px-4 max-md:py-3" :class="i === 4 ? 'max-lg:col-span-2 lg:max-xl:col-span-4' : ''">
            <BoneLine :line="32" class="w-24" />
            <p class="mt-1 truncate text-cap text-fg-3">{{ s }}</p>
          </div>
        </div>
      </section>

      <!-- The channel's band holds its room too; it asks YouTube only once the page is there. -->
      <YouTubeBand v-if="store.isOwner && store.selectedPage?.youtube" still :page-id="store.selectedPage.id" :channel="store.selectedPage.youtube" class="mb-6 max-md:mb-3" />

      <!-- Contributors (super admin): heading, then tiles on desktop or rows and a button on phones. -->
      <section v-if="store.isOwner" class="panel mb-6 overflow-hidden max-md:mb-3">
        <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 px-5 pt-4 pb-3.5 max-md:px-4">
          <h2 class="text-section font-semibold">Contributors</h2>
          <p class="flex-1 text-cap whitespace-nowrap text-fg-3">All Pages · last 28 days</p>
          <BoneLine :line="18" class="w-60 max-w-full" />
        </div>
        <div class="flex divide-x divide-line border-t border-line max-md:hidden">
          <div v-for="i in 3" :key="i" class="flex min-w-0 flex-1 flex-col px-5 pt-4 pb-3.5">
            <div class="flex h-[32.25px] items-end justify-between"><span class="bone h-6 w-24" /><span class="bone h-6 w-20" /></div>
            <span class="bone mt-3 h-1.5 rounded-full" />
            <BoneLine :line="16" class="mt-3 mb-[15.5px] w-40 max-w-full" />
            <div class="mt-3 flex items-center gap-2.5 border-t border-line pt-3">
              <span class="bone size-[32px] shrink-0 rounded-full" />
              <span class="flex h-[36px] flex-1 items-center"><span class="bone h-3 w-28" /></span>
              <span class="bone h-6 w-12" />
            </div>
          </div>
        </div>
        <div class="md:hidden">
          <div class="divide-y divide-line border-t border-line">
            <div v-for="i in 3" :key="i" class="px-4 py-3">
              <div class="flex h-[36px] items-center gap-2.5">
                <span class="bone size-[32px] shrink-0 rounded-full" />
                <span class="bone h-3 w-28" />
                <span class="bone ml-auto h-4 w-14" />
              </div>
              <span class="bone mt-2.5 h-1.5 rounded-full" />
            </div>
          </div>
          <div class="border-t border-line px-4 py-3"><span class="bone h-[44px] rounded-[10px]" /></div>
        </div>
      </section>

      <section class="panel mb-6 p-5 max-md:hidden">
        <h2 class="mb-4 flex min-h-[32px] items-center text-section font-semibold">Strategy for this week</h2>
        <StrategyBones :count="4" />
      </section>

      <div class="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section class="panel p-5">
          <BoneLine :line="20" class="mb-4 w-28" />
          <div class="flex h-[160px] items-end gap-[3px]">
            <span v-for="(h, i) in bars" :key="i" class="bone flex-1 rounded-b-none" :style="{ height: `${h}%` }" />
          </div>
          <div class="mt-2 flex justify-between"><BoneLine :line="16" class="w-9" /><BoneLine :line="16" class="w-9" /></div>
        </section>
        <section class="panel p-5">
          <h2 class="text-section font-semibold">Best times to post</h2>
          <p class="mb-4 text-cap text-fg-3">Average views vs your median post, by local time</p>
          <!-- The loaded table's own layout: a row of hour labels, then seven days of six cells. -->
          <table class="w-full border-separate border-spacing-[3px] text-cap">
            <thead>
              <tr>
                <th class="w-10" />
                <th v-for="b in 6" :key="b"><BoneLine :line="16" class="mx-auto w-8" /></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in 7" :key="d">
                <th class="pr-1"><span class="bone h-2.5 w-6" /></th>
                <td v-for="b in 6" :key="b" class="h-6 p-0"><span class="bone h-6 rounded-sm" /></td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      <div class="mt-6 grid gap-6 lg:grid-cols-2">
        <section v-for="t in lists" :key="t.title" class="panel min-w-0 p-5">
          <h2 class="text-section font-semibold">{{ t.title }}</h2>
          <p class="mb-2 text-cap text-fg-3">{{ t.note }}</p>
          <div class="divide-y divide-line">
            <div v-for="i in 5" :key="i" class="flex items-center gap-3 py-2.5">
              <span class="bone size-10 shrink-0" />
              <div class="min-w-0 flex-1">
                <BoneLine :line="20" :class="['w-[78%]', 'w-[56%]', 'w-[70%]', 'w-[48%]', 'w-[64%]'][i - 1]" />
                <BoneLine :line="16" class="w-36 max-w-full" />
              </div>
              <div class="shrink-0">
                <BoneLine :line="20" class="ml-auto w-10" />
                <BoneLine :line="16" class="ml-auto w-8" />
              </div>
              <!-- The link out: a button, so 32px high and 44px on phones. -->
              <span class="btn shrink-0 px-2"><span class="bone size-4" /></span>
            </div>
          </div>
        </section>
      </div>
    </template>
  </SkeletonRegion>
</template>
