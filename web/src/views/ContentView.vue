<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { api, type PhotoPostListItem } from "../api";
import ContentList from "../components/content/ContentList.vue";
import PhotosPane from "../components/content/PhotosPane.vue";
import PublishedPane from "../components/content/PublishedPane.vue";
import YouTubeVideosPane from "../components/content/YouTubeVideosPane.vue";
import YouTubeIcon from "../components/YouTubeIcon.vue";
import ThumbnailResultsPane from "../components/content/ThumbnailResultsPane.vue";
import Icon from "../components/Icon.vue";
import { batchIn, postIn, type ContentStatus } from "../lib/content";
import { onBack } from "../lib/attention";
import { matches, movieText, postText, wordsOf } from "../lib/search";
import { useAppStore } from "../stores/app";
import NoPage from "../components/NoPage.vue";

/**
 * Everything made for the selected Page in one place (Figma 72): movies and photo posts by where they stand
 * (To do, Scheduled, Published), narrowed by type. Published reads the Page's videos and Reels from Facebook.
 * Contributors see their movies only. Each tab and filter has its own address.
 */
const store = useAppStore();
const route = useRoute();
const router = useRouter();
const page = computed(() => store.selectedPage);

const TABS: { name: string; status: ContentStatus; label: string }[] = [
  { name: "batches", status: "todo", label: "To do" },
  { name: "content-scheduled", status: "scheduled", label: "Scheduled" },
  { name: "videos", status: "published", label: "Published" },
];
const status = computed<ContentStatus>(() => TABS.find((t) => t.name === route.name)?.status ?? "todo");
/** Published, for the super admin, is what Facebook has; everyone else sees this app's own records. */
const fromFacebook = computed(() => status.value === "published" && store.isOwner);
/** Published has two sides where the Page has a channel (Figma 89): what Facebook has, and what YouTube has. */
const channel = computed(() => (fromFacebook.value ? (page.value?.youtube ?? null) : null));
const onYouTube = computed(() => !!channel.value && route.query.on === "youtube");
const sourceTo = (youtube: boolean): RouteLocationRaw => ({ name: "videos", query: { ...(youtube ? { on: "youtube" } : {}), ...searchQuery.value } });

// ---- Photo posts made here: the super admin's only ----------------------------------------------------
const posts = ref<PhotoPostListItem[]>([]);
const postsLoaded = ref(false);
const error = ref<string | null>(null);
async function loadPosts() {
  const id = page.value?.id;
  posts.value = [];
  postsLoaded.value = false;
  if (!id || !store.isOwner) return void (postsLoaded.value = true);
  try {
    const r = await api.photoPosts(id);
    if (page.value?.id === id) posts.value = r.posts; // skip the answer for a Page no longer shown
  } catch (e) {
    if (page.value?.id === id) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (page.value?.id === id) postsLoaded.value = true;
  }
}
// Two sources, not one that returns both in a new array: the app reloads its Pages every 20 seconds, and a new array
// counts as a change each time, which emptied this list and moved every card.
watch([() => page.value?.id, () => store.isOwner], loadPosts, { immediate: true });
/** What changed meanwhile, without emptying the list. */
async function updatePosts() {
  const id = page.value?.id;
  if (!id || !store.isOwner || !postsLoaded.value) return;
  const before = posts.value;
  const r = await api.photoPosts(id).catch(() => null); // the list on screen still stands
  // Not over a list that changed while waiting (another Page, or a post deleted here), nor when nothing is new.
  if (r && posts.value === before && page.value?.id === id && JSON.stringify(r.posts) !== JSON.stringify(before)) posts.value = r.posts;
}
onBeforeUnmount(onBack(() => void updatePosts()));
/** With each reload of the app's data (every 20 seconds): once a scheduled post's time has come, until it shows as posted. */
watch(
  () => store.pages,
  () => posts.value.some((p) => p.status === "scheduled" && p.scheduledFor && Date.parse(p.scheduledFor) <= Date.now()) && void updatePosts(),
);
watch(() => route.fullPath, () => (error.value = null));

// ---- Search (Figma 79), kept in the address --------------------------------------------------------------
const inAddress = () => (typeof route.query.q === "string" ? route.query.q.slice(0, 100) : "");
const search = ref(inAddress());
const searchBox = ref<HTMLInputElement | null>(null);
/** For links: the tabs and types keep the search. */
const searchQuery = computed(() => (search.value.trim() ? { q: search.value.trim() } : {}));
let addressTimer: ReturnType<typeof setTimeout> | undefined;
function putInAddress() {
  addressTimer = undefined;
  const { q: _, ...rest } = route.query;
  if (inAddress() !== search.value.trim()) void router.replace({ query: { ...rest, ...searchQuery.value } });
}
watch(search, () => {
  clearTimeout(addressTimer);
  addressTimer = setTimeout(putInAddress, 300);
});
// Back, or a link: unless something is being typed.
watch(inAddress, (q) => {
  if (!addressTimer && q !== search.value.trim()) search.value = q;
});
watch(
  () => page.value?.id,
  (_, before) => before && (search.value = ""),
);
onBeforeUnmount(() => clearTimeout(addressTimer));
function clearSearch() {
  search.value = "";
  searchBox.value?.focus();
}
const words = computed(() => wordsOf(search.value));
const foundPosts = computed(() => posts.value.filter((p) => matches(words.value, postText(p))));
const foundMovies = computed(() => store.pageBatches.filter((b) => matches(words.value, b.title, movieText(b))));

// ---- Type filter, kept in the address ----------------------------------------------------------------
const FILTERS = computed(() =>
  onYouTube.value
    ? [
        { key: "all", label: "All" },
        { key: "videos", label: "Regular videos" },
        { key: "shorts", label: "Shorts" },
      ]
    : fromFacebook.value
    ? [
        { key: "all", label: "All" },
        { key: "videos", label: "Videos" },
        { key: "reels", label: "Reels" },
        { key: "photos", label: "Photos" },
        { key: "thumbnails", label: "Thumbnail results" },
      ]
    : [
        { key: "all", label: "All" },
        { key: "movies", label: "Movies" },
        { key: "photos", label: "Photos" },
      ],
);
const type = computed(() => {
  if (!store.isOwner) return "movies";
  const q = route.query.type;
  return typeof q === "string" && FILTERS.value.some((f) => f.key === q) ? q : "all";
});
/** The filters scroll sideways on phones: keep the one in use in view, also when opened from a link. */
const chips = ref<HTMLElement | null>(null);
watch(
  [type, chips],
  async () => {
    await nextTick();
    const row = chips.value;
    const chip = row?.querySelector<HTMLElement>("[aria-current]");
    if (row && chip) row.scrollLeft = chip.offsetLeft - row.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2;
  },
  { flush: "post" },
);
/** While searching, the counts are of what matches. */
const movies = (s: ContentStatus) => foundMovies.value.filter(batchIn(s)).length;
const photos = (s: ContentStatus) => foundPosts.value.filter(postIn(s)).length;
const ready = computed(() => store.batchesLoaded && postsLoaded.value);
/** Facebook's own list has no total, so Published shows a count only where this app keeps the records. */
function tabCount(s: ContentStatus): number | null {
  if (!ready.value || (s === "published" && store.isOwner)) return null;
  return movies(s) + photos(s);
}
function filterCount(key: string): number | null {
  if (!ready.value) return null;
  if (key === "photos") return photos(status.value);
  if (fromFacebook.value) return null;
  return key === "movies" ? movies(status.value) : movies(status.value) + photos(status.value);
}
/** Nothing on this tab at all: the filter has nothing to filter, so it goes, and one empty state speaks for every type. */
const bare = computed(() => ready.value && !fromFacebook.value && !store.pageBatches.some(batchIn(status.value)) && !posts.value.some(postIn(status.value)));
/** Facebook's own list says when Published has nothing; with no Page there is nothing to filter either. */
const nothingPublished = ref(false);
const showFilters = computed(() => !bare.value && (!!channel.value || !(fromFacebook.value && (!page.value || (type.value === "all" && nothingPublished.value)))));
const tabTo = (t: (typeof TABS)[number]): RouteLocationRaw => ({
  name: t.name,
  // Movies and Photos mean the same on To do and Scheduled; Published has its own filters.
  query: { ...(t.status !== "published" && status.value !== "published" && type.value !== "all" && store.isOwner ? { type: type.value } : {}), ...searchQuery.value },
});
const filterTo = (key: string): RouteLocationRaw => ({ name: route.name as string, query: { ...(onYouTube.value ? { on: "youtube" } : {}), ...(key === "all" ? {} : { type: key }), ...searchQuery.value } });

// ---- Header -----------------------------------------------------------------------------------------
/** New movies the super admin would miss here: they wait on other Pages. */
const elsewhere = computed(() =>
  !store.isOwner
    ? []
    : store.pages
        .filter((p) => p.id !== page.value?.id)
        .map((p) => ({ id: p.id, name: p.name, n: store.batches.filter((b) => b.pageId === p.id && b.status === "new").length }))
        .filter((p) => p.n),
);
function openNew(pageId: string) {
  store.selectPage(pageId);
  void router.push({ name: "batches" }); // where new movies are listed
}
const removed = (id: string) => (posts.value = posts.value.filter((p) => p.id !== id));
</script>

<template>
  <header class="mb-4 flex flex-wrap items-end gap-3 md:mb-5">
    <div class="min-w-0 flex-1">
      <h1 class="text-page font-semibold">Content</h1>
      <p v-if="!store.isOwner" class="mt-1 text-small text-fg-3">The Page owner reviews and posts your uploads.</p>
      <p v-else-if="elsewhere.length" class="mt-1 flex flex-wrap gap-x-4 text-small">
        <button v-for="p in elsewhere" :key="p.id" type="button" class="text-left font-medium text-accent hover:underline max-md:min-h-[44px]" @click="openNew(p.id)">
          {{ p.n }} new on {{ p.name }}
        </button>
      </p>
    </div>
  </header>

  <p v-if="error" role="alert" class="notice notice-bad mb-4">{{ error }}</p>

  <nav aria-label="Content by status" class="flex gap-1 border-b border-line">
    <RouterLink
      v-for="t in TABS"
      :key="t.name"
      :to="tabTo(t)"
      :aria-current="status === t.status ? 'page' : undefined"
      class="-mb-px flex h-9 items-center gap-1.5 border-b-2 px-3 text-small whitespace-nowrap max-md:h-[44px]"
      :class="status === t.status ? 'border-accent font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg'"
    >
      {{ t.label }}
      <span v-if="tabCount(t.status) !== null" class="tnum text-cap font-normal text-fg-3">{{ tabCount(t.status) }}</span>
    </RouterLink>
  </nav>

  <!-- Filters on the left; the open list puts its view switch on the right (#content-tools). -->
  <div v-show="showFilters" class="flex min-h-[52px] items-center gap-3 py-2 max-md:flex-wrap max-md:gap-y-2">
    <!-- Facebook or YouTube: only on a Page that has a channel. -->
    <div v-if="channel" role="group" aria-label="Published on" class="flex shrink-0 overflow-hidden rounded-md border border-line-strong">
      <RouterLink
        v-for="s in [false, true]"
        :key="String(s)"
        :to="sourceTo(s)"
        :aria-current="onYouTube === s ? 'true' : undefined"
        class="flex h-8 items-center gap-2 px-3 text-small outline-offset-[-2px] max-md:h-[44px] max-md:px-4"
        :class="[onYouTube === s ? 'bg-hover font-medium text-fg' : 'text-fg-2 hover:text-fg', { 'border-l border-line-strong': s }]"
      >
        <YouTubeIcon v-if="s" />
        <svg v-else width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" class="shrink-0">
          <circle cx="8" cy="8" r="8" fill="#1877F2" />
          <path d="M10.9 10.3l.35-2.3H9.05V6.5c0-.63.3-1.25 1.3-1.25h1V3.3s-.9-.16-1.77-.16c-1.8 0-2.98 1.1-2.98 3.07V8H4.6v2.3h2V16h2.45v-5.7z" fill="#fff" />
        </svg>
        {{ s ? "YouTube" : "Facebook" }}
      </RouterLink>
    </div>
    <nav
      v-if="store.isOwner"
      ref="chips"
      aria-label="Content by type"
      class="-my-1 flex min-w-0 flex-1 gap-2 overflow-x-auto py-1 [scrollbar-width:none] max-md:-mx-4 max-md:px-4"
      :class="{ 'max-md:basis-full': channel }"
    >
      <RouterLink
        v-for="f in FILTERS"
        :key="f.key"
        :to="filterTo(f.key)"
        :aria-current="type === f.key ? 'true' : undefined"
        class="flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-small max-md:h-[44px] max-md:px-4"
        :class="type === f.key ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-2 hover:text-fg'"
      >
        {{ f.label }}
        <span v-if="filterCount(f.key) !== null" class="tnum text-cap font-normal" :class="type === f.key ? 'text-fg-2' : 'text-fg-3'">{{ filterCount(f.key) }}</span>
      </RouterLink>
    </nav>
    <!-- Thumbnail results is a list of changes, not of posts. On phones the box has a line of its own. -->
    <div v-if="type !== 'thumbnails'" role="search" class="relative ml-auto flex w-60 shrink-0 items-center max-md:order-last max-md:w-full">
      <Icon name="search" :size="16" class="pointer-events-none absolute left-2.5 text-fg-3" />
      <input
        ref="searchBox"
        v-model="search"
        type="text"
        enterkeyhint="search"
        autocomplete="off"
        maxlength="100"
        :placeholder="onYouTube ? 'Search this channel' : 'Search content'"
        :aria-label="onYouTube ? 'Search this channel' : 'Search content'"
        class="field h-8 w-full px-8 max-md:h-[44px] max-md:pr-11 max-md:text-[16px]"
        @keydown.esc="clearSearch"
      />
      <button v-if="search" type="button" class="absolute right-0 grid size-8 place-items-center rounded text-fg-2 hover:text-fg max-md:size-[44px]" aria-label="Clear search" @click="clearSearch">
        <Icon name="x" :size="16" />
      </button>
    </div>
    <div id="content-tools" class="flex shrink-0 items-center gap-2 empty:hidden" />
  </div>

  <!-- Movies can be uploaded before a Page is connected, so their list still shows. -->
  <NoPage v-if="!page && store.isOwner && (fromFacebook || type === 'photos')" />
  <YouTubeVideosPane v-else-if="onYouTube" :type="type === 'videos' || type === 'shorts' ? type : 'all'" :query="search" @clear="clearSearch" />
  <PhotosPane v-else-if="type === 'photos' && !bare" :key="`photos-${status}`" :status="status" :posts="foundPosts" :loaded="postsLoaded" :query="search.trim()" @clear="clearSearch" @deleted="removed" @error="error = $event" />
  <ThumbnailResultsPane v-else-if="type === 'thumbnails'" />
  <PublishedPane v-else-if="fromFacebook" :type="type as 'all' | 'videos' | 'reels'" :posts="posts" :posts-loaded="postsLoaded" :query="search" @nothing="nothingPublished = $event" @clear="clearSearch" />
  <ContentList v-else :status="status" :type="bare ? 'all' : (type as 'all' | 'movies')" :posts="foundPosts" :posts-loaded="postsLoaded" :query="search.trim()" @clear="clearSearch" @deleted="removed" @error="error = $event" />
</template>
