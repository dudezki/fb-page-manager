<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { duration, num } from "../../format";
import { matches, wordsOf } from "../../lib/search";
import { youtubeApi, type ChannelSummary, type ChannelVideo } from "../../lib/youtubeApi";
import { useAppStore } from "../../stores/app";
import EmptyState from "../EmptyState.vue";
import Icon from "../Icon.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import StatusBar from "../StatusBar.vue";
import YouTubeIcon from "../YouTubeIcon.vue";

/**
 * Content › Published › YouTube (Figma 89 B): every video on the selected Page's channel, posted from here or not,
 * with YouTube's own numbers. Read from YouTube each time; a row opens the video there. Only what differs from a
 * normal public video is marked. Super admin only: the host shows this where the Page has a channel.
 */
const props = defineProps<{ query: string }>();
const emit = defineEmits<{ clear: [] }>();
const store = useAppStore();
const page = computed(() => store.selectedPage);

const videos = ref<ChannelVideo[]>([]);
const channel = ref<ChannelSummary | null>(null);
const reconnect = ref(false);
const next = ref<string | null>(null);
/** A fresh list, not "Load more": the only case that shows the skeleton. */
const fresh = ref(true);
const loading = ref(false);
const error = ref<string | null>(null);
/** The error is about the next page, so it is told at the bottom, where the person is. */
const moreFailed = ref(false);
const skeleton = useSkeleton(fresh);
/** Counts up when the Page changes, so a late answer for the previous one is dropped. */
let run = 0;

async function load(more = false) {
  const id = page.value?.id;
  if (!id || (more && (loading.value || !next.value))) return;
  const mine = more ? run : ++run;
  if (!more) {
    fresh.value = true;
    videos.value = [];
    next.value = null;
  }
  loading.value = true;
  error.value = null;
  moreFailed.value = false;
  try {
    const r = await youtubeApi.videos(id, more ? (next.value ?? undefined) : undefined);
    if (mine !== run) return;
    channel.value = r.channel;
    reconnect.value = r.reconnect;
    const have = new Set(videos.value.map((v) => v.id));
    videos.value = more ? [...videos.value, ...r.videos.filter((v) => !have.has(v.id))] : r.videos;
    next.value = r.next;
  } catch (e) {
    if (mine !== run) return;
    error.value = e instanceof Error ? e.message : String(e);
    moreFailed.value = more;
  } finally {
    if (mine === run) {
      loading.value = false;
      fresh.value = false;
    }
  }
}
watch(() => page.value?.id, () => void load(), { immediate: true });

// ---- Search: what is loaded, then further back on request -----------------------------------------------
const words = computed(() => wordsOf(props.query));
const searching = computed(() => words.value.length > 0);
const shown = computed(() => (searching.value ? videos.value.filter((v) => matches(words.value, v.title)) : videos.value));
/** A few pages per press, so one search can't use up the day's reads from YouTube. */
const PAGES_PER_SEARCH = 4;
const looking = ref(false);
async function searchOlder() {
  if (looking.value) return;
  looking.value = true;
  const mine = run;
  const before = shown.value.length;
  for (let i = 0; i < PAGES_PER_SEARCH && next.value && mine === run && searching.value && shown.value.length === before && !error.value; i++) await load(true);
  looking.value = false;
}
// A search with nothing among the loaded ones looks further by itself, once.
watch([searching, () => fresh.value], () => searching.value && !fresh.value && !shown.value.length && next.value && void searchOlder());

const checked = computed(() => `${videos.value.length.toLocaleString()} ${videos.value.length === 1 ? "video" : "videos"}`);
const matchCount = computed(() => `${shown.value.length.toLocaleString()} ${shown.value.length === 1 ? "match" : "matches"}`);

// ---- A row ------------------------------------------------------------------------------------------------
type Tone = "text-bad" | "text-warn" | "text-fg-2" | "text-fg-3";
/** Only what differs from a public video that plays. */
function mark(v: ChannelVideo): { text: string; tone: Tone } | null {
  if (v.state === "failed") return { text: "YouTube couldn’t process it", tone: "text-bad" };
  if (v.state === "rejected") return { text: "YouTube rejected it", tone: "text-bad" };
  if (v.state === "working") return { text: "Processing", tone: "text-fg-3" };
  if (v.publishAt && Date.parse(v.publishAt) > Date.now() && v.visibility === "private") return { text: `Goes public ${dateTime(v.publishAt)}`, tone: "text-warn" };
  if (v.visibility === "private") return { text: "Private", tone: "text-fg-2" };
  if (v.visibility === "unlisted") return { text: "Unlisted", tone: "text-fg-2" };
  return null;
}
const thisYear = new Date().getFullYear();
const day = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(d.getFullYear() !== thisYear && { year: "numeric" }) });
};
const dateTime = (iso: string) => `${day(iso)}, ${new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
/** Hours too, for long videos. */
const length = (sec: number | null) => (sec === null ? "" : sec >= 3600 ? `${Math.floor(sec / 3600)}:${duration(sec % 3600).padStart(5, "0")}` : duration(sec));
const isScheduled = (v: ChannelVideo) => !!v.publishAt && Date.parse(v.publishAt) > Date.now() && v.visibility === "private";
/** YouTube gives no number: likes hidden, comments off, or not live yet. */
const figure = (n: number | null) => (n === null ? "–" : num(n));
const NUMBERS = [
  { key: "views", label: "Views" },
  { key: "likes", label: "Likes" },
  { key: "comments", label: "Comments" },
] as const;
const numbersLine = (v: ChannelVideo) =>
  NUMBERS.filter((n) => v[n.key] !== null)
    .map((n) => `${num(v[n.key])} ${v[n.key] === 1 ? n.label.toLowerCase().replace(/s$/, "") : n.label.toLowerCase()}`)
    .join(" · ");

const totals = computed(() => {
  const c = channel.value;
  if (!c) return "";
  const s = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
  return [c.title, c.subscribers === null ? null : s(c.subscribers, "subscriber", "subscribers"), s(c.videos, "video", "videos"), s(c.views, "view", "views")].filter(Boolean).join(" · ");
});
const settingsTo = computed(() => ({ name: "settings-page", params: { pageId: page.value?.id ?? "" }, hash: "#youtube" }));
const COLS = "md:grid md:grid-cols-[88px_minmax(0,1fr)_72px_72px] lg:grid-cols-[88px_minmax(0,1fr)_72px_64px_84px_88px] xl:grid-cols-[88px_minmax(0,1fr)_minmax(0,170px)_96px_72px_64px_84px_88px] md:items-center md:gap-4";
</script>

<template>
  <div>
    <SkeletonRegion v-if="skeleton" label="Loading the channel’s videos">
      <div v-for="i in 6" :key="i" class="flex items-center gap-4 border-b border-line py-2.5 max-md:mb-3 max-md:flex-col max-md:items-stretch max-md:gap-0 max-md:overflow-hidden max-md:rounded-xl max-md:border max-md:py-0">
        <span class="bone h-[50px] w-[88px] shrink-0 rounded-md max-md:aspect-video max-md:h-auto max-md:w-full max-md:rounded-none" />
        <span class="flex min-w-0 flex-1 flex-col gap-2 max-md:p-3">
          <span class="bone h-3" :style="{ width: `${220 - i * 18}px`, maxWidth: '100%' }" />
          <span class="bone h-3 w-16" />
        </span>
        <span class="bone h-3 w-10 max-md:hidden" />
      </div>
    </SkeletonRegion>

    <!-- One line and one action -->
    <div v-else-if="reconnect" class="flex min-h-[min(40dvh,280px)] flex-col items-center justify-center gap-3 px-4 text-center">
      <p class="flex items-center gap-2 text-small"><Icon name="alert" class="shrink-0 text-warn" /> YouTube needs to be reconnected.</p>
      <RouterLink :to="settingsTo" class="btn btn-secondary max-md:h-[44px]">Reconnect YouTube</RouterLink>
    </div>
    <div v-else-if="error && !moreFailed" class="flex min-h-[min(40dvh,280px)] flex-col items-center justify-center gap-3 px-4 text-center" role="alert">
      <p class="flex items-center gap-2 text-small text-bad"><Icon name="alert" class="shrink-0" /> {{ error }}</p>
      <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="load()">Try again</button>
    </div>

    <template v-else-if="!fresh">
      <template v-if="shown.length">
        <div class="hidden border-b border-line py-2 text-cap text-fg-3" :class="COLS" aria-hidden="true">
          <span />
          <span>Video</span>
          <span class="max-xl:hidden" />
          <span class="max-xl:hidden">Published</span>
          <span class="text-right">Views</span>
          <span class="text-right max-lg:hidden">Likes</span>
          <span class="text-right max-lg:hidden">Comments</span>
          <span />
        </div>
        <ul class="max-md:flex max-md:flex-col max-md:gap-3 max-md:pt-1">
          <li
            v-for="v in shown"
            :key="v.id"
            class="group relative border-line hover:bg-surface max-md:overflow-hidden max-md:rounded-xl max-md:border max-md:bg-surface md:border-b md:py-2.5"
            :class="COLS"
          >
            <span class="relative block overflow-hidden bg-raised max-md:aspect-video md:h-[50px] md:w-[88px] md:rounded-md">
              <img v-if="v.thumbnail" :src="v.thumbnail" alt="" loading="lazy" referrerpolicy="no-referrer" class="size-full object-cover" />
              <span v-else class="grid size-full place-items-center text-fg-3"><Icon name="play" /></span>
            </span>
            <div class="min-w-0 max-md:p-3">
              <!-- The row is the link: its whole area opens the video on YouTube. -->
              <a
                :href="v.url"
                target="_blank"
                rel="noopener noreferrer"
                class="block truncate text-small font-medium text-fg outline-offset-2 after:absolute after:inset-0 after:content-[''] max-md:text-body max-md:whitespace-normal max-md:wrap-anywhere"
                :aria-label="`${v.title}. Open on YouTube`"
                >{{ v.title }}</a
              >
              <p class="tnum truncate text-cap text-fg-3 max-md:mt-1 max-md:text-small max-md:whitespace-normal">
                {{ length(v.durationSec) }}<span v-if="v.publishedAt && !isScheduled(v)" class="xl:hidden"> · {{ day(v.publishedAt) }}</span>
              </p>
              <p v-if="numbersLine(v)" class="tnum mt-1 text-small text-fg-3 md:hidden">{{ numbersLine(v) }}</p>
              <p v-if="mark(v)" class="mt-1 truncate text-cap max-md:text-small max-md:whitespace-normal xl:hidden" :class="mark(v)!.tone">{{ mark(v)!.text }}</p>
            </div>
            <span class="truncate text-cap max-xl:hidden" :class="mark(v)?.tone">{{ mark(v)?.text }}</span>
            <span class="tnum text-small text-fg max-xl:hidden">{{ isScheduled(v) ? "–" : day(v.publishedAt) }}</span>
            <span class="tnum text-right text-small max-md:hidden" :class="v.views === null ? 'text-fg-3' : 'text-fg'">{{ figure(v.views) }}</span>
            <span class="tnum text-right text-small max-lg:hidden" :class="v.likes === null ? 'text-fg-3' : 'text-fg'">{{ figure(v.likes) }}</span>
            <span class="tnum text-right text-small max-lg:hidden" :class="v.comments === null ? 'text-fg-3' : 'text-fg'">{{ figure(v.comments) }}</span>
            <span class="flex justify-end max-md:absolute max-md:top-2 max-md:right-2">
              <component
                :is="v.facebook.batchId ? 'RouterLink' : 'a'"
                v-if="v.facebook && (v.facebook.batchId || v.facebook.videoId)"
                v-bind="v.facebook.batchId ? { to: { name: 'batch', params: { id: v.facebook.batchId } } } : { href: `https://www.facebook.com/${encodeURIComponent(v.facebook.videoId!)}`, target: '_blank', rel: 'noopener noreferrer' }"
                class="relative z-10 inline-flex items-center gap-1.5 rounded-md text-cap text-fg-2 hover:text-fg hover:underline max-md:h-[44px] max-md:border max-md:border-line-strong max-md:bg-app/85 max-md:px-2.5 max-md:text-fg"
                :aria-label="`${v.title}: also on Facebook. Open that post`"
              >
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" class="shrink-0">
                  <circle cx="8" cy="8" r="8" fill="#1877F2" />
                  <path d="M10.9 10.3l.35-2.3H9.05V6.5c0-.63.3-1.25 1.3-1.25h1V3.3s-.9-.16-1.77-.16c-1.8 0-2.98 1.1-2.98 3.07V8H4.6v2.3h2V16h2.45v-5.7z" fill="#fff" />
                </svg>
                Facebook
              </component>
            </span>
          </li>
        </ul>
      </template>

      <EmptyState v-else-if="searching && (next || looking || moreFailed)" graphic="no-match" title="No match so far" :text="`${checked} checked.`">
        <button type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="looking" @click="searchOlder">{{ looking ? "Searching…" : moreFailed ? "Try again" : "Keep searching" }}</button>
      </EmptyState>
      <EmptyState v-else-if="searching" graphic="no-match" :title="`No videos match “${query.trim()}”`" :text="`All ${checked} on this channel were checked.`">
        <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="emit('clear')">Clear search</button>
      </EmptyState>
      <EmptyState v-else graphic="movies" title="No videos on this channel yet" text="Videos you also post to YouTube will appear here." />

      <p v-if="moreFailed && shown.length" role="alert" class="mt-3 text-center text-small text-bad">{{ error }}</p>
      <div v-if="next && shown.length && !searching" class="mt-4 flex justify-center">
        <button type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="loading" @click="load(true)">{{ loading ? "Loading…" : moreFailed ? "Try again" : "Load more" }}</button>
      </div>

      <!-- Counts live here only -->
      <StatusBar v-if="channel">
        <span class="flex min-w-0 items-center gap-2"><YouTubeIcon /><span class="tnum truncate">{{ totals }}</span></span>
        <span v-if="searching && (shown.length || looking)" class="tnum ml-auto flex items-center gap-3" role="status">
          {{ looking ? `Searching older videos · ${checked} checked` : `${matchCount} in ${next ? `the newest ${checked}` : `all ${checked}`}` }}
          <button v-if="next && shown.length && !looking" type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="searchOlder">Search older</button>
        </span>
        <span v-else-if="videos.length && !searching" class="tnum ml-auto max-md:hidden">{{ next ? `Newest ${videos.length.toLocaleString()}` : `All ${videos.length.toLocaleString()}` }} shown</span>
      </StatusBar>
    </template>
  </div>
</template>
