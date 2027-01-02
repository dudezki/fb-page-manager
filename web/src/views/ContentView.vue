<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { api, type Batch, type PhotoPostListItem } from "../api";
import PostToInstagramDrawer from "../components/PostToInstagramDrawer.vue";
import ContentList from "../components/content/ContentList.vue";
import PhotosPane from "../components/content/PhotosPane.vue";
import PublishedPane from "../components/content/PublishedPane.vue";
import YouTubeVideosPane from "../components/content/YouTubeVideosPane.vue";
import InstagramPostsPane from "../components/content/InstagramPostsPane.vue";
import InstagramIcon from "../components/InstagramIcon.vue";
import YouTubeIcon from "../components/YouTubeIcon.vue";
import FacebookIcon from "../components/FacebookIcon.vue";
import Dropdown from "../components/Dropdown.vue";
import ThumbnailResultsPane from "../components/content/ThumbnailResultsPane.vue";
import Icon from "../components/Icon.vue";
import { batchIn, postIn, type ContentStatus } from "../lib/content";
import { onBack } from "../lib/attention";
import { useInstagramPlanned } from "../composables/useInstagramPlanned";
import { duration } from "../format";
import type { PlannedVideo } from "../lib/instagramApi";
import { matches, movieText, postText, wordsOf } from "../lib/search";
import { useAppStore } from "../stores/app";
import { useTodoStore } from "../stores/todo";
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
/** Published has a side for each place the Page posts to (Figma 89, 101): Facebook, its YouTube channel, its Instagram account. */
type Place = "facebook" | "youtube" | "instagram";
const places = computed<{ value: Place; label: string }[]>(() => [
  { value: "facebook", label: "Facebook" },
  ...(page.value?.youtube ? [{ value: "youtube" as const, label: "YouTube" }] : []),
  ...(page.value?.instagram ? [{ value: "instagram" as const, label: "Instagram" }] : []),
]);
/** One place needs no choice. */
const choice = computed(() => fromFacebook.value && places.value.length > 1);
/** Where it was published, as one dropdown beside search (Figma 99). Each place keeps its own address. */
const place = computed<Place>(() => (choice.value && places.value.find((p) => p.value === route.query.on)?.value) || "facebook");
const onYouTube = computed(() => place.value === "youtube");
const onInstagram = computed(() => place.value === "instagram");
const placeQuery = (p: Place) => (p === "facebook" ? {} : { on: p });
const placeTo = (p: Place): RouteLocationRaw => ({ name: "videos", query: { ...placeQuery(p), ...searchQuery.value } });
const searchLabel = computed(() => (onYouTube.value ? "Search this channel" : onInstagram.value ? "Search this account" : "Search content"));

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

// ---- Videos that wait for their time on Instagram (Figma 103 B) ------------------------------------------
const planned = useInstagramPlanned(
  () => (store.isOwner && store.me?.app.instagram && page.value?.instagram ? page.value.id : null),
  () => store.pages,
);
watch(planned.error, (e) => e && (error.value = `Couldn't get what waits for Instagram. ${e}`));
/** One that wasn't posted from here has no page of its own: its address opens the drawer over this list. */
const opened = ref<PlannedVideo | null>(null);
const openNow = computed(() => status.value === "scheduled" && !!opened.value && route.query.instagram === opened.value.videoId);
watch(
  [() => route.query.instagram, planned.posts],
  async ([id]) => {
    const video = planned.posts.value.find((p) => p.video.videoId === id)?.video;
    if (!video || opened.value?.videoId === id) return;
    opened.value = null;
    await nextTick();
    opened.value = video;
  },
  { immediate: true },
);
function closeInstagram() {
  const { instagram: _, ...rest } = route.query;
  void router.replace({ query: rest });
}
/** Cancelled or sent now, it has left this list, and the drawer goes with it. */
async function changedInstagram() {
  const id = opened.value?.videoId;
  await planned.load();
  if (openNow.value && opened.value?.videoId === id && !planned.posts.value.some((p) => p.video.videoId === id)) closeInstagram();
}
const infoOf = (v: PlannedVideo) => ({
  title: v.title,
  text: v.text,
  about: [v.format === "video" ? "Video" : "Reel", v.durationSec !== null ? duration(v.durationSec) : "", v.postedAt ? new Date(v.postedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : ""].filter(Boolean).join(" · "),
  thumbnail: v.thumbnail,
});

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
    : onInstagram.value
    ? [
        { key: "all", label: "All" },
        { key: "reels", label: "Reels" },
        { key: "photos", label: "Photos" },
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
const foundPlanned = computed(() => planned.posts.value.filter((p) => matches(words.value, p.video.title, p.video.text)));
/** While searching, the counts are of what matches. A video waiting for Instagram counts with the movies. */
const todo = useTodoStore();
/** A movie that is out everywhere it can go is not to do any more (Figma 110). */
const leftOut = (s: ContentStatus) => (b: Batch) => s === "todo" && store.isOwner && !!page.value && todo.hides(b);
const movies = (s: ContentStatus) => foundMovies.value.filter(batchIn(s)).filter((b) => !leftOut(s)(b)).length + (s === "scheduled" ? foundPlanned.value.length : 0);
const photos = (s: ContentStatus) => foundPosts.value.filter(postIn(s)).length;
const ready = computed(() => store.batchesLoaded && postsLoaded.value && planned.loaded.value);
/** Facebook's own list has no total, so Published shows a count only where this app keeps the records. */
function tabCount(s: ContentStatus): number | null {
  if (!ready.value || (s === "published" && store.isOwner)) return null;
  return movies(s) + photos(s);
}
function filterCount(key: string): number | null {
  if (!ready.value) return null;
  if (onInstagram.value) return null;
  if (key === "photos") return photos(status.value);
  if (fromFacebook.value) return null;
  return key === "movies" ? movies(status.value) : movies(status.value) + photos(status.value);
}
/** Nothing on this tab at all: the filter has nothing to filter, so it goes, and one empty state speaks for every type. */
const bare = computed(() => ready.value && !fromFacebook.value && !store.pageBatches.some(batchIn(status.value)) && !posts.value.some(postIn(status.value)) && !(status.value === "scheduled" && planned.posts.value.length));
/** Facebook's own list says when Published has nothing; with no Page there is nothing to filter either. */
const nothingPublished = ref(false);
const showFilters = computed(() => !bare.value && (choice.value || !(fromFacebook.value && (!page.value || (type.value === "all" && nothingPublished.value)))));
const tabTo = (t: (typeof TABS)[number]): RouteLocationRaw => ({
  name: t.name,
  // Movies and Photos mean the same on To do and Scheduled; Published has its own filters.
  query: { ...(t.status !== "published" && status.value !== "published" && type.value !== "all" && store.isOwner ? { type: type.value } : {}), ...searchQuery.value },
});
const filterTo = (key: string): RouteLocationRaw => ({ name: route.name as string, query: { ...placeQuery(place.value), ...(key === "all" ? {} : { type: key }), ...searchQuery.value } });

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

  <!-- Type chips on the left; where it was published, search and the open list's view switch (#content-tools) on the right. -->
  <div v-show="showFilters" class="flex min-h-[52px] items-center gap-3 py-2 max-md:flex-wrap max-md:gap-y-2">
    <nav
      v-if="store.isOwner"
      ref="chips"
      aria-label="Content by type"
      class="-my-1 flex min-w-0 flex-1 gap-2 overflow-x-auto py-1 [scrollbar-width:none] max-md:-mx-4 max-md:px-4"
      :class="{ 'max-md:basis-full': choice }"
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
    <!-- Only on a Page that has more than Facebook. -->
    <Dropdown
      v-if="choice"
      :model-value="place"
      :options="places"
      label="Published on"
      class="!h-8 shrink-0 max-md:!h-[44px]"
      @update:model-value="(v) => router.push(placeTo(v))"
    >
      <template #mark="{ value }"><YouTubeIcon v-if="value === 'youtube'" :width="16" /><InstagramIcon v-else-if="value === 'instagram'" :size="16" /><FacebookIcon v-else /></template>
    </Dropdown>
    <!-- Thumbnail results is a list of changes, not of posts. On phones the box has a line of its own, or shares the dropdown's. -->
    <div
      v-if="type !== 'thumbnails'"
      role="search"
      class="relative flex w-60 shrink-0 items-center"
      :class="choice ? 'max-md:w-auto max-md:min-w-0 max-md:flex-1' : 'ml-auto max-md:order-last max-md:w-full'"
    >
      <Icon name="search" :size="16" class="pointer-events-none absolute left-2.5 text-fg-3" />
      <input
        ref="searchBox"
        v-model="search"
        type="text"
        enterkeyhint="search"
        autocomplete="off"
        maxlength="100"
        :placeholder="searchLabel"
        :aria-label="searchLabel"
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
  <InstagramPostsPane v-else-if="onInstagram" :type="type === 'reels' || type === 'photos' ? type : 'all'" :query="search" :planned="foundPlanned" @clear="clearSearch" @sent="planned.load" />
  <PhotosPane v-else-if="type === 'photos' && !bare" :key="`photos-${status}`" :status="status" :posts="foundPosts" :loaded="postsLoaded" :query="search.trim()" @clear="clearSearch" @deleted="removed" @error="error = $event" />
  <ThumbnailResultsPane v-else-if="type === 'thumbnails'" />
  <PublishedPane v-else-if="fromFacebook" :type="type as 'all' | 'videos' | 'reels'" :posts="posts" :posts-loaded="postsLoaded" :query="search" @nothing="nothingPublished = $event" @clear="clearSearch" />
  <ContentList v-else :status="status" :type="bare ? 'all' : (type as 'all' | 'movies')" :posts="foundPosts" :instagram="status === 'scheduled' ? foundPlanned : []" :posts-loaded="postsLoaded && planned.loaded.value" :query="search.trim()" @clear="clearSearch" @deleted="removed" @error="error = $event" />
  <PostToInstagramDrawer v-if="opened && page" :open="openNow" :video="{ pageId: page.id, videoId: opened.videoId! }" :info="infoOf(opened)" @close="closeInstagram" @changed="changedInstagram" />
</template>
