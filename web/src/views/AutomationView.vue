<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import Avatar from "../components/Avatar.vue";
import Icon from "../components/Icon.vue";
import SkeletonRegion from "../components/SkeletonRegion.vue";
import BoneLine from "../components/skeletons/BoneLine.vue";
import StateNote from "../components/automation/StateNote.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { ago, usd } from "../format";
import { automationApi, clock, pausedLine, type OverviewPage } from "../lib/automationApi";
import { useAppStore } from "../stores/app";

/** Automation (Figma 51): one line per Page, which opens its workflow. The owner's; phones keep only Pause all. */
const store = useAppStore();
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
const toggle = (p: OverviewPage) => act(p.id, () => (p.paused ? automationApi.resume(p.id) : automationApi.pause(p.id)));
const pauseAll = () => act("all", automationApi.pauseAll);

const all = computed(() => pages.value ?? []);
const running = computed(() => all.value.filter((p) => p.mode !== "off" && !p.paused));
const on = computed(() => running.value.filter((p) => p.mode === "on").length);
const inTest = computed(() => running.value.length - on.value);
const paused = computed(() => all.value.filter((p) => p.paused).length);
const nobody = computed(() => !!pages.value && !all.value.some((p) => p.receives));
const summary = computed(() =>
  [`${all.value.length} ${all.value.length === 1 ? "Page" : "Pages"}`, on.value && `${on.value} on`, inTest.value && `${inTest.value} in test`, paused.value && `${paused.value} paused`].filter(Boolean).join(" · "),
);
const totals = computed(() => {
  const n = all.value.reduce((s, p) => s + p.repliesToday, 0);
  const cost = all.value.reduce((s, p) => s + (p.monthCostUsd ?? 0), 0);
  return [n && `${n} automatic ${n === 1 ? "reply" : "replies"} today`, cost && `${usd(cost)} this month`].filter(Boolean).join(" · ");
});
const lastReply = (iso: string) => (Date.now() - Date.parse(iso) < 3600_000 || new Date(iso).toDateString() !== new Date().toDateString() ? ago(iso) : clock(iso));
const phoneLine = computed(() => {
  const count = (n: number) => `${n} ${n === 1 ? "Page" : "Pages"}`;
  if (on.value) return `${count(on.value)} ${on.value === 1 ? "is" : "are"} replying automatically. You can still take over any chat from the Inbox.`;
  return inTest.value ? `${count(inTest.value)} ${inTest.value === 1 ? "is" : "are"} in Test, so nothing is sent.` : "No Page is replying automatically.";
});
</script>

<template>
  <div class="-mx-4 -mt-4 flex flex-col md:-mx-6 md:-my-6 md:h-dvh lg:-mx-8">
    <header class="flex items-center gap-4 border-b border-line px-4 py-3 md:px-6 md:py-5">
      <div class="min-w-0 flex-1">
        <h1 class="text-page font-semibold">Automation</h1>
        <p class="mt-1.5 text-small text-fg-2 max-md:hidden">Automatic Messenger replies. Each Page has its own workflow. In Test, its replies are saved as drafts and nothing is sent.</p>
      </div>
      <button v-if="running.length" type="button" class="btn btn-secondary max-md:hidden" :disabled="!!busy" @click="pauseAll"><Icon name="pause" /> Pause all</button>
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
          <button v-if="running.length" type="button" class="btn btn-secondary mt-3 w-full" :disabled="!!busy" @click="pauseAll"><Icon name="pause" /> Pause all</button>
        </template>
      </div>

      <SkeletonRegion v-if="skeleton" label="Loading automation…" class="max-md:hidden">
        <div class="flex h-[34px] items-center border-b border-line px-6"><BoneLine :line="16" class="w-16" /></div>
        <div v-for="i in 5" :key="i" class="flex h-11 items-center gap-2 border-b border-line px-6">
          <span class="bone size-6 shrink-0 rounded-full" /><BoneLine :line="18" class="w-40" /><BoneLine :line="18" class="ml-12 w-20" />
        </div>
      </SkeletonRegion>
      <StateNote v-else-if="nobody" text="No Page can receive messages yet." class="max-md:hidden">
        <RouterLink :to="{ name: 'settings-connect' }" class="btn btn-secondary">Connect a Page</RouterLink>
      </StateNote>

      <div v-else-if="pages" class="fade-in min-h-0 flex-1 overflow-auto max-md:hidden">
        <table class="w-full min-w-[960px] table-fixed border-collapse text-left text-small">
          <thead class="text-cap whitespace-nowrap text-fg-3">
            <tr class="border-b border-line">
              <th scope="col" class="w-[24%] py-2.5 pr-3 pl-6 font-normal">Page</th>
              <th scope="col" class="w-[24%] px-3 font-normal">Assistant</th>
              <th scope="col" class="w-[11%] px-3 font-normal">Replies today</th>
              <th scope="col" class="w-[15%] px-3 font-normal">Waiting for a person</th>
              <th scope="col" class="w-[9%] px-3 font-normal">This month</th>
              <th scope="col" class="w-[10%] px-3 font-normal">Last reply</th>
              <th scope="col" class="w-[104px] pr-6"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in pages" :key="p.id" class="group relative h-11 border-b border-line transition-colors focus-within:bg-raised hover:bg-raised">
              <td class="pr-3 pl-6">
                <span class="flex items-center gap-2">
                  <Avatar :name="p.name" :src="p.pictureUrl" :size="24" />
                  <RouterLink :to="{ name: 'automation-page', params: { pageId: p.id } }" class="truncate font-medium text-fg outline-offset-[-2px] after:absolute after:inset-0">{{ p.name }}</RouterLink>
                </span>
              </td>
              <td class="truncate px-3">
                <span v-if="p.paused" class="flex items-center gap-1.5 text-warn"><Icon name="alert" :size="14" /><span class="truncate" :title="pausedLine(p.paused)">{{ pausedLine(p.paused) }}</span></span>
                <span v-else-if="!p.receives" class="flex items-center gap-1.5 text-warn"><Icon name="alert" :size="14" />Finish setup</span>
                <span v-else-if="p.mode === 'test'" class="text-fg">Test <span class="ml-1 text-cap text-fg-3">sends nothing</span></span>
                <span v-else :class="p.mode === 'on' ? 'text-fg' : 'text-fg-3'">{{ p.mode === "on" ? "On" : "Off" }}</span>
              </td>
              <td class="tnum px-3 font-medium text-fg">{{ p.repliesToday || "" }}</td>
              <td class="px-3"><span v-if="p.waiting" class="count w-fit">{{ p.waiting }}</span></td>
              <td class="tnum px-3 text-fg-2">{{ p.monthCostUsd ? usd(p.monthCostUsd) : "" }}</td>
              <td class="tnum truncate px-3 text-fg-2">{{ p.lastReplyAt ? lastReply(p.lastReplyAt) : "" }}</td>
              <td class="pr-3 text-right">
                <button
                  v-if="p.mode !== 'off'"
                  type="button"
                  class="btn btn-ghost relative z-10 h-8 !text-fg hoverable:opacity-0 hoverable:group-focus-within:opacity-100 hoverable:group-hover:opacity-100"
                  :disabled="!!busy"
                  :aria-label="`${p.paused ? 'Resume' : 'Pause'} ${p.name}`"
                  @click="toggle(p)"
                >
                  <Icon :name="p.paused ? 'play' : 'pause'" :size="14" /> {{ p.paused ? "Resume" : "Pause" }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <footer v-if="pages && !nobody" class="tnum flex min-h-8 items-center gap-4 border-t border-line px-6 text-cap text-fg-3 max-md:hidden">
        <span class="flex-1">{{ summary }}</span><span>{{ totals }}</span>
      </footer>
    </template>
  </div>
</template>
