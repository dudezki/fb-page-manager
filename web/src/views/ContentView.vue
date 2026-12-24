<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { api, type PhotoPostListItem } from "../api";
import ContentList from "../components/content/ContentList.vue";
import PhotosPane from "../components/content/PhotosPane.vue";
import PublishedPane from "../components/content/PublishedPane.vue";
import ThumbnailResultsPane from "../components/content/ThumbnailResultsPane.vue";
import Icon from "../components/Icon.vue";
import { batchIn, postIn, type ContentStatus } from "../lib/content";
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
watch(() => [page.value?.id, store.isOwner], loadPosts, { immediate: true });
watch(() => route.fullPath, () => (error.value = null));

// ---- Type filter, kept in the address ----------------------------------------------------------------
const FILTERS = computed(() =>
  fromFacebook.value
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
const movies = (s: ContentStatus) => store.pageBatches.filter(batchIn(s)).length;
const photos = (s: ContentStatus) => posts.value.filter(postIn(s)).length;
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
const bare = computed(() => ready.value && !fromFacebook.value && !filterCount("all"));
/** Facebook's own list says when Published has nothing; with no Page there is nothing to filter either. */
const nothingPublished = ref(false);
const showFilters = computed(() => !bare.value && !(fromFacebook.value && (!page.value || (type.value === "all" && nothingPublished.value))));
const tabTo = (t: (typeof TABS)[number]): RouteLocationRaw => ({
  name: t.name,
  // Movies and Photos mean the same on To do and Scheduled; Published has its own filters.
  query: t.status !== "published" && status.value !== "published" && type.value !== "all" && store.isOwner ? { type: type.value } : {},
});
const filterTo = (key: string): RouteLocationRaw => ({ name: route.name as string, query: key === "all" ? {} : { type: key } });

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
const creating = ref(false);
async function newPost() {
  if (!page.value || creating.value) return;
  creating.value = true;
  error.value = null;
  try {
    const { post } = await api.createDraft(page.value.id);
    await router.push({ name: "post", params: { id: post.id } });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    creating.value = false;
  }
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
    <button v-if="store.isOwner" type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="!page || creating" @click="newPost">
      <Icon name="square-plus" /> {{ creating ? "Starting…" : "New post" }}
    </button>
    <RouterLink :to="{ name: 'new-batch' }" class="btn btn-primary max-md:hidden"><Icon name="upload" /> Upload a movie</RouterLink>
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
  <div v-if="store.isOwner" v-show="showFilters" class="flex min-h-[52px] items-center gap-3 py-2">
    <nav
      ref="chips"
      aria-label="Content by type"
      class="flex min-w-0 flex-1 gap-2 max-md:-mx-4 max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]"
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
    <div id="content-tools" class="flex shrink-0 items-center gap-2" />
  </div>

  <!-- Movies can be uploaded before a Page is connected, so their list still shows. -->
  <NoPage v-if="!page && store.isOwner && (fromFacebook || type === 'photos')" />
  <PhotosPane v-else-if="type === 'photos' && !bare" :key="`photos-${status}`" :status="status" :posts="posts" :loaded="postsLoaded" @deleted="removed" @error="error = $event" @new-post="newPost" />
  <ThumbnailResultsPane v-else-if="type === 'thumbnails'" />
  <PublishedPane v-else-if="fromFacebook" :type="type as 'all' | 'videos' | 'reels'" :posts="posts" :posts-loaded="postsLoaded" @nothing="nothingPublished = $event" />
  <ContentList v-else :status="status" :type="bare ? 'all' : (type as 'all' | 'movies')" :posts="posts" :posts-loaded="postsLoaded" @deleted="removed" @error="error = $event" />
</template>
