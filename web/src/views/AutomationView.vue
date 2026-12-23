<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon, { type IconName } from "../components/Icon.vue";
import SkeletonRegion from "../components/SkeletonRegion.vue";
import BoneLine from "../components/skeletons/BoneLine.vue";
import PostAutomationDrawer from "../components/automation/PostAutomationDrawer.vue";
import StateNote from "../components/automation/StateNote.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { ago, usd } from "../format";
import { automationApi, clock, pausedLine, type OverviewPage, type Paused } from "../lib/automationApi";
import { postAutomationApi, scheduleLine } from "../lib/postAutomationApi";
import { useAppStore } from "../stores/app";

/** Automation (Figma 64): what runs for the Page picked in the sidebar, one line each. The owner's; phones keep only pausing. */
const store = useAppStore();
const route = useRoute();
const router = useRouter();
const pages = ref<OverviewPage[] | null>(null);
const failed = ref(false);
const busy = ref<string | null>(null);
const problem = ref<string | null>(null);
const loading = computed(() => store.isOwner && !pages.value && !failed.value);
const skeleton = useSkeleton(loading);

async function load() {
  if (!store.isOwner) return;
  try {
    pages.value = (await automationApi.overview()).pages;
    failed.value = false;
  } catch {
    if (!pages.value) failed.value = true; // a quiet refresh that fails keeps the last list
  }
}
function retry() {
  failed.value = false;
  void load();
}
const refresh = () => !document.hidden && !busy.value && void load();
const timer = setInterval(refresh, 30_000);
document.addEventListener("visibilitychange", refresh);
onMounted(load);
onBeforeUnmount(() => {
  clearInterval(timer);
  document.removeEventListener("visibilitychange", refresh);
});

async function act(key: string, work: () => Promise<unknown>) {
  if (busy.value) return;
  busy.value = key;
  problem.value = null;
  try {
    await work();
    await load();
  } catch (e) {
    problem.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}
const pauseAll = () => act("all", automationApi.pauseAll);

/** Follows the sidebar, unless the drawer has something to lose and the person stays. */
const shownId = ref(store.selectedPage?.id);
const drawerEl = ref<InstanceType<typeof PostAutomationDrawer> | null>(null);
watch(
  () => store.selectedPage?.id,
  (id) => {
    if (id === shownId.value) return;
    if (drawerEl.value && !drawerEl.value.leave()) store.selectPage(shownId.value!);
    else shownId.value = id;
  },
);
const page = computed(() => pages.value?.find((p) => p.id === shownId.value) ?? null);
interface Line {
  key: "inbox" | "posts";
  name: string;
  icon: IconName;
  to: object;
  on: boolean;
  paused: Paused | null;
  /** What needs a person, in amber. */
  attention: string | null;
  status: string;
  detail: string;
  today: string;
  waiting: number;
  monthCostUsd: number | null;
  lastAt: string | null;
  toggle: () => Promise<unknown>;
}
const lines = computed<Line[]>(() => {
  const p = page.value;
  if (!p) return [];
  const posts = p.posts;
  return [
    {
      key: "inbox",
      name: "Inbox automation",
      icon: "inbox",
      to: { name: "automation-page", params: { pageId: p.id } },
      on: p.mode !== "off",
      paused: p.paused,
      attention: p.receives ? null : "Finish setup",
      status: { off: "Off", test: "Test", on: "On" }[p.mode],
      detail: p.mode === "test" ? "sends nothing" : "",
      today: p.repliesToday ? `${p.repliesToday} ${p.repliesToday === 1 ? "reply" : "replies"}` : "",
      waiting: p.waiting,
      monthCostUsd: p.monthCostUsd,
      lastAt: p.lastReplyAt,
      toggle: () => (p.paused ? automationApi.resume(p.id) : automationApi.pause(p.id)),
    },
    {
      key: "posts",
      name: "Post automation",
      icon: "calendar",
      to: { name: "automation", query: { open: "posts" } },
      on: posts.enabled,
      paused: posts.paused,
      attention: posts.problem && !posts.running ? `Couldn’t plan the week: ${posts.problem}` : null,
      status: posts.running ? "Planning the week…" : posts.enabled ? "On" : "Off",
      detail: posts.enabled && !posts.running ? scheduleLine(posts) : "",
      today: "",
      waiting: posts.waiting,
      monthCostUsd: posts.monthCostUsd,
      lastAt: posts.lastRunAt,
      toggle: () => (posts.paused ? postAutomationApi.resume(p.id) : postAutomationApi.pause(p.id)),
    },
  ];
});
const drawer = computed(() => route.query.open === "posts" && !!page.value);
const closeDrawer = () => router.push({ name: "automation" });

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const anyOn = (p: OverviewPage) => (p.mode !== "off" && !p.paused) || (p.posts.enabled && !p.posts.paused);
const running = computed(() => (pages.value ?? []).filter(anyOn));
const others = computed(() => running.value.filter((p) => p.id !== page.value?.id).length);
const active = computed(() => lines.value.filter((l) => l.on && !l.paused).length);
const summary = computed(() => {
  const paused = lines.value.filter((l) => l.on && l.paused).length;
  return [count(lines.value.length, "automation"), active.value && `${active.value} on`, paused && `${paused} paused`].filter(Boolean).join(" · ");
});
const othersLine = computed(() => (others.value ? `${count(others.value, "other Page")} ${others.value === 1 ? "has" : "have"} automations on` : ""));
/** "37 min ago", "9:14 AM" earlier today, "Sun, 6:02 PM" this week, then the days. */
const last = (iso: string) => {
  const at = new Date(iso);
  const age = Date.now() - +at;
  if (age < 3600_000) return ago(iso);
  if (at.toDateString() === new Date().toDateString()) return clock(iso);
  return age < 6 * 86_400_000 ? `${at.toLocaleDateString(undefined, { weekday: "short" })}, ${clock(iso)}` : ago(iso);
};
const phoneLine = computed(() => (page.value ? `${active.value ? count(active.value, "automation") : "No automation"} ${active.value > 1 ? "are" : "is"} on for ${page.value.name}.` : ""));
</script>

<template>
  <div class="-mx-4 -mt-4 flex flex-col md:-mx-6 md:-my-6 md:h-dvh lg:-mx-8">
    <header class="flex items-center gap-4 border-b border-line px-4 py-3 md:px-6 md:py-5">
      <div class="min-w-0 flex-1">
        <h1 class="text-page font-semibold">Automation</h1>
      </div>
      <button v-if="running.length" type="button" class="btn btn-secondary max-md:hidden" :disabled="!!busy" @click="pauseAll"><Icon name="pause" /> Pause every Page</button>
    </header>
    <p v-if="problem" role="alert" class="notice notice-bad rounded-none">{{ problem }}</p>

    <StateNote v-if="!store.isOwner" text="Only the owner sets up automation.">
      <RouterLink to="/inbox" class="btn btn-secondary">Back to Inbox</RouterLink>
    </StateNote>
    <StateNote v-else-if="failed" text="Couldn’t load automation." bad>
      <button type="button" class="btn btn-secondary" @click="retry">Try again</button>
    </StateNote>
    <template v-else>
      <!-- Phones: setting up needs a desk, stopping never does. -->
      <div class="px-4 py-5 md:hidden">
        <p class="text-body text-fg-2">Automation is set up on a larger screen.</p>
        <template v-if="pages">
          <p class="mt-3 text-small text-fg-3">{{ phoneLine }}</p>
          <button v-if="running.length" type="button" class="btn btn-secondary mt-3 w-full" :disabled="!!busy" @click="pauseAll"><Icon name="pause" /> Pause every Page</button>
        </template>
      </div>

      <SkeletonRegion v-if="skeleton" label="Loading automation…" class="max-md:hidden">
        <div class="flex h-[34px] items-center border-b border-line px-6"><BoneLine :line="16" class="w-16" /></div>
        <div v-for="i in 2" :key="i" class="flex h-11 items-center gap-2 border-b border-line px-6">
          <span class="bone size-4 shrink-0 rounded-sm" /><BoneLine :line="18" class="w-40" /><BoneLine :line="18" class="ml-12 w-20" />
        </div>
      </SkeletonRegion>
      <StateNote v-else-if="pages && !page" text="No Page is connected yet." class="max-md:hidden">
        <RouterLink :to="{ name: 'settings-connect' }" class="btn btn-secondary">Connect a Page</RouterLink>
      </StateNote>

      <div v-else-if="page" class="fade-in relative flex min-h-0 flex-1 max-md:hidden">
        <div class="min-w-0 flex-1 overflow-auto">
          <table class="w-full table-fixed border-collapse text-left text-small" :class="drawer ? 'min-w-[540px]' : 'min-w-[900px]'">
            <thead class="text-cap whitespace-nowrap text-fg-3">
              <tr class="border-b border-line">
                <th scope="col" class="py-2.5 pr-3 pl-6 font-normal" :class="drawer ? 'w-[34%]' : 'w-[20%]'">Automation</th>
                <th scope="col" class="px-3 font-normal" :class="drawer ? 'w-[32%]' : 'w-[25%]'">Status</th>
                <th scope="col" class="px-3 font-normal">Today</th>
                <th scope="col" class="px-3 font-normal">Waiting for you</th>
                <template v-if="!drawer">
                  <th scope="col" class="px-3 font-normal">This month</th>
                  <th scope="col" class="px-3 font-normal">Last run</th>
                  <th scope="col" class="w-[104px] pr-6"><span class="sr-only">Actions</span></th>
                </template>
              </tr>
            </thead>
            <tbody>
              <tr v-for="l in lines" :key="l.key" class="group relative h-11 border-b border-line transition-colors focus-within:bg-raised hover:bg-raised" :class="{ 'bg-raised': drawer && l.key === 'posts' }">
                <td class="pr-3 pl-6">
                  <span class="flex items-center gap-2">
                    <Icon :name="l.icon" :size="16" class="shrink-0 text-fg-2" />
                    <RouterLink :to="l.to" class="truncate font-medium text-fg outline-offset-[-2px] after:absolute after:inset-0">{{ l.name }}</RouterLink>
                  </span>
                </td>
                <td class="truncate px-3">
                  <span v-if="l.on && l.paused" class="flex items-center gap-1.5 text-warn"><Icon name="alert" :size="14" /><span class="truncate" :title="pausedLine(l.paused)">{{ pausedLine(l.paused) }}</span></span>
                  <span v-else-if="l.attention" class="flex items-center gap-1.5 text-warn"><Icon name="alert" :size="14" /><span class="truncate" :title="l.attention">{{ l.attention }}</span></span>
                  <span v-else :class="l.on ? 'text-fg' : 'text-fg-3'">{{ l.status }}<span v-if="l.detail" class="ml-2 text-cap text-fg-3">{{ l.detail }}</span></span>
                </td>
                <td class="tnum px-3 text-fg">{{ l.today }}</td>
                <td class="px-3"><span v-if="l.waiting" class="count w-fit">{{ l.waiting }}</span></td>
                <template v-if="!drawer">
                  <td class="tnum px-3 text-fg-2">{{ l.monthCostUsd ? usd(l.monthCostUsd) : "" }}</td>
                  <td class="tnum truncate px-3 text-fg-2">{{ l.lastAt ? last(l.lastAt) : "" }}</td>
                  <td class="pr-3 text-right">
                    <button
                      v-if="l.on"
                      type="button"
                      class="btn btn-ghost relative z-10 h-8 !text-fg hoverable:opacity-0 hoverable:group-focus-within:opacity-100 hoverable:group-hover:opacity-100"
                      :disabled="!!busy"
                      :aria-label="`${l.paused ? 'Resume' : 'Pause'} ${l.name}`"
                      @click="act(l.key, l.toggle)"
                    >
                      <Icon :name="l.paused ? 'play' : 'pause'" :size="14" /> {{ l.paused ? "Resume" : "Pause" }}
                    </button>
                  </td>
                </template>
              </tr>
            </tbody>
          </table>
        </div>
        <PostAutomationDrawer v-if="drawer" ref="drawerEl" :key="page.id" :page-id="page.id" @close="closeDrawer" @changed="load" />
      </div>
      <footer v-if="page" class="tnum flex min-h-8 items-center gap-4 border-t border-line px-6 text-cap text-fg-3 max-md:hidden">
        <span class="flex-1">{{ summary }}</span><span>{{ othersLine }}</span>
      </footer>
    </template>
  </div>
</template>
