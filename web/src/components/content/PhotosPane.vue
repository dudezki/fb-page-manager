<script setup lang="ts">
import NewPostMenu from "../NewPostMenu.vue";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { aiImageUrl, api, type PhotoPost, type PhotoPostListItem } from "../../api";
import Icon, { type IconName } from "../Icon.vue";
import StatusBar from "../StatusBar.vue";
import ModelLogo from "../ModelLogo.vue";
import PostHoverCard from "../PostHoverCard.vue";
import { ago, usd, when } from "../../format";
import { POST_STATUS, postIn, type ContentStatus } from "../../lib/content";
import { modelById } from "../../lib/imageModels";
import { postText } from "../../lib/search";
import { useAppStore } from "../../stores/app";
import EmptyState from "../EmptyState.vue";
import MatchLine from "./MatchLine.vue";
import NoPage from "../NoPage.vue";

/**
 * The Content page with only photos showing: the selected Page's photo posts for one tab (drafts, scheduled, or
 * already on Facebook). The page loads the posts and draws the heading, tabs and filters; this draws the list.
 * Three views of the same list, remembered on this device: a detailed List, a Grid of equal tiles, and Masonry
 * cards at each image's own shape. Model, image count and AI cost come from the images made for each post.
 */
const props = defineProps<{ status: ContentStatus; posts: PhotoPostListItem[]; loaded: boolean; /** What the page is searched for. The posts are already narrowed to it. */ query: string }>();
const emit = defineEmits<{ deleted: [id: string]; error: [message: string]; clear: [] }>();

const store = useAppStore();
const page = computed(() => store.selectedPage);

/** The photo-post status this tab lists. */
const tab = computed(() => POST_STATUS[props.status]);
const rows = computed(() => props.posts.filter(postIn(props.status)));

const EMPTY: Record<ContentStatus, { title: string; text: string }> = {
  todo: { title: "No photo drafts", text: "Start a photo post and it stays here until you post it." },
  scheduled: { title: "No photos scheduled", text: "Give a photo post a time and it waits here until it goes live." },
  published: { title: "No photos posted yet", text: "Photo posts made in this app appear here once they’re live." },
};

// ---- View: List, Grid or Masonry, remembered on this device -----------------------------------------------
type View = "list" | "grid" | "masonry";
const VIEWS: { v: View; l: string; icon: IconName }[] = [
  { v: "list", l: "List", icon: "list" },
  { v: "grid", l: "Grid", icon: "grid" },
  { v: "masonry", l: "Masonry", icon: "cards" },
];
const saved = localStorage.getItem("postsView");
const view = ref<View>(saved === "grid" || saved === "masonry" ? saved : "list");
watch(view, (v) => {
  localStorage.setItem("postsView", v);
  hover.value = null;
});

async function remove(p: PhotoPost) {
  if (!confirm("Delete this draft and its images? This can't be undone.")) return;
  try {
    await api.deleteDraft(p.id);
    hover.value = null;
    emit("deleted", p.id);
  } catch (e) {
    emit("error", e instanceof Error ? e.message : String(e));
  }
}

/** On a tile's top right corner: on hover or keyboard focus, always there on touch screens. Beside the link, not inside it. */
const DELETE_ON_TILE =
  "group/del absolute top-1 right-1 z-10 grid size-10 place-items-center rounded-full transition-opacity focus-visible:opacity-100 max-md:size-[44px] md:opacity-0 md:group-hover:opacity-100 [@media(hover:none)]:!opacity-100";

/** The post's one line: the caption, else what the photo shows, else that it's empty. */
const line = (p: PhotoPost) => (p.caption.trim() || p.prompt.trim() || "Empty draft").split("\n")[0]!;
const hasText = (p: PhotoPost) => Boolean(p.caption.trim() || p.prompt.trim());
const modelLabel = (p: PhotoPostListItem) => (p.summary.model ? (modelById(p.summary.model)?.label ?? p.summary.model) : null);
const provider = (p: PhotoPostListItem) => (p.summary.model ? (modelById(p.summary.model)?.provider ?? p.summary.model.split("/")[0] ?? "") : "");
const cost = (p: PhotoPostListItem) => (p.summary.costUsd === null ? null : usd(p.summary.costUsd));
const time = (p: PhotoPost) => (p.status === "posted" ? when(p.postedAt) : p.status === "scheduled" ? when(p.scheduledFor) : `Edited ${ago(p.updatedAt)}`);
/** Everything a tile shows or hides, for its accessible name. */
const describe = (p: PhotoPostListItem) =>
  [
    line(p),
    p.summary.characterName,
    modelLabel(p) ?? (p.summary.uploaded ? "Uploaded photo" : null),
    p.summary.imagesMade ? `${p.summary.imagesMade} image${p.summary.imagesMade === 1 ? "" : "s"} made` : null,
    cost(p) ? `AI cost ${cost(p)}` : null,
    time(p),
  ]
    .filter(Boolean)
    .join(", ");

// Totals for the open tab, for the status bar.
const totals = computed(() => ({
  images: rows.value.reduce((n, p) => n + p.summary.imagesMade, 0),
  cost: rows.value.reduce((n, p) => n + (p.summary.costUsd ?? 0), 0),
  priced: rows.value.some((p) => p.summary.costUsd !== null),
}));

// ---- Hover / focus details (Grid and Masonry) ----------------------------------------------------------------
const hover = ref<{ post: PhotoPostListItem; el: HTMLElement } | null>(null);
const show = (post: PhotoPostListItem, e: Event) => (hover.value = { post, el: e.currentTarget as HTMLElement });
const hide = () => (hover.value = null);
watch(tab, hide);

// ---- Masonry: shortest-column placement so reading order stays left to right ---------------------------------
const RATIO: Record<PhotoPost["aspect"], number> = { "16:9": 9 / 16, "9:16": 16 / 9, "1:1": 1, "4:5": 5 / 4 };
const masonryEl = ref<HTMLElement | null>(null);
const width = ref(0);
let observer: ResizeObserver | null = null;
watch(masonryEl, (el) => {
  observer?.disconnect();
  if (!el) return;
  observer = new ResizeObserver(([e]) => (width.value = e!.contentRect.width));
  observer.observe(el);
});
onBeforeUnmount(() => observer?.disconnect());
const columns = computed(() => {
  const n = width.value >= 1024 ? 4 : width.value >= 640 ? 3 : 2;
  const cols: PhotoPostListItem[][] = Array.from({ length: n }, () => []);
  const heights = Array(n).fill(0) as number[];
  for (const p of rows.value) {
    const i = heights.indexOf(Math.min(...heights));
    cols[i]!.push(p);
    heights[i]! += RATIO[p.aspect] + 0.45; // image plus roughly the card's text, in column widths
  }
  return cols;
});
</script>

<template>
  <!-- The view toggle sits in the page's filter row. -->
  <Teleport v-if="!loaded || rows.length" defer to="#content-tools">
    <div role="group" aria-label="View" class="flex rounded-md border border-line-strong p-0.5">
      <button
        v-for="o in VIEWS"
        :key="o.v"
        type="button"
        class="grid h-7 w-8 place-items-center rounded-sm transition-colors max-md:h-9 max-md:w-11"
        :class="view === o.v ? 'bg-hover text-fg' : 'text-fg-3 hover:text-fg'"
        :aria-pressed="view === o.v"
        :aria-label="`${o.l} view`"
        :title="`${o.l} view`"
        @click="view = o.v"
      >
        <Icon :name="o.icon" />
      </button>
    </div>
  </Teleport>

  <NoPage v-if="!page" />

  <template v-else>
    <ul v-if="!loaded" class="divide-y divide-line" aria-hidden="true">
      <li v-for="i in 3" :key="i" class="flex items-center gap-3 py-2.5"><span class="bone size-10 rounded" /><span class="bone h-4 w-2/3 rounded" /></li>
    </ul>

    <EmptyState v-else-if="!rows.length && query" graphic="no-match" :title="`No photos or text posts match “${query}”`">
      <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="emit('clear')">Clear search</button>
    </EmptyState>
    <EmptyState v-else-if="!rows.length" graphic="images" :title="EMPTY[status].title" :text="EMPTY[status].text">
      <NewPostMenu v-if="status === 'todo'" class="btn btn-secondary max-md:h-11">New post</NewPostMenu>
    </EmptyState>

    <!-- List: one line per post; on phones the details fold into a second line. -->
    <div v-else-if="view === 'list'" class="overflow-x-auto">
      <div
        class="grid grid-cols-[minmax(0,1fr)_110px_150px_56px_72px_88px_156px_32px] items-center gap-4 border-b border-line py-2.5 text-cap font-medium text-fg-3 max-md:hidden"
        aria-hidden="true"
      >
        <span class="pl-[52px]">Caption</span><span>Character</span><span>Image model</span><span class="text-right">Images</span><span class="text-right">AI cost</span><span>By</span>
        <span class="text-right">{{ { posted: "Posted", scheduled: "Goes live", draft: "Edited" }[tab] }}</span><span />
      </div>
      <ul class="divide-y divide-line border-b border-line">
        <li
          v-for="p in rows"
          :key="p.id"
          class="group relative grid items-center gap-x-4 py-2.5 hover:bg-raised/60 max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-2 md:grid-cols-[minmax(0,1fr)_110px_150px_56px_72px_88px_156px_32px]"
        >
          <div class="flex min-w-0 items-center gap-3">
            <img v-if="p.imageId && p.kind !== 'text'" :src="aiImageUrl(p.imageId)" alt="" loading="lazy" class="size-10 shrink-0 rounded bg-black object-cover" />
            <span v-else class="grid size-10 shrink-0 place-items-center rounded bg-raised text-fg-3"><Icon :name="p.kind === 'text' ? 'edit' : 'image'" :size="18" /></span>
            <div class="min-w-0 flex-1">
              <!-- The row is the link; the stretched pseudo-element makes the whole row clickable. -->
              <RouterLink
                :to="{ name: 'post', params: { id: p.id } }"
                class="block truncate text-body after:absolute after:inset-0"
                :class="hasText(p) ? 'text-fg' : 'text-fg-3'"
                :aria-label="describe(p)"
                >{{ line(p) }}</RouterLink
              >
              <MatchLine v-if="query" :query="query" :title="line(p)" :text="postText(p)" />
              <p class="truncate text-cap text-fg-3 md:hidden">
                {{ [modelLabel(p) ?? (p.summary.uploaded ? "Uploaded" : null), cost(p), time(p)].filter(Boolean).join(" · ") }}
              </p>
            </div>
          </div>
          <span class="truncate text-small text-fg-2 max-md:hidden">{{ p.summary.characterName }}</span>
          <span class="flex min-w-0 items-center gap-2 text-small max-md:hidden">
            <template v-if="modelLabel(p)"><ModelLogo :provider="provider(p)" :size="18" /><span class="truncate text-fg-2">{{ modelLabel(p) }}</span></template>
            <span v-else-if="p.summary.uploaded" class="text-fg-3">Uploaded</span>
          </span>
          <span class="tnum text-right text-small text-fg-2 max-md:hidden">{{ p.summary.imagesMade || "" }}</span>
          <span class="tnum text-right text-small font-medium text-fg max-md:hidden">{{ cost(p) }}</span>
          <span class="truncate text-small text-fg-2 max-md:hidden">{{ p.summary.byName }}</span>
          <span class="tnum text-right text-cap text-fg-3 max-md:hidden" :title="when(p.scheduledFor ?? p.postedAt ?? p.updatedAt)">{{ time(p) }}</span>
          <span class="flex justify-end">
            <a
              v-if="p.status === 'posted' && p.permalink"
              :href="p.permalink"
              target="_blank"
              rel="noopener"
              class="relative z-10 grid size-8 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 max-md:size-11"
              aria-label="View on Facebook"
              ><Icon name="arrow-up-right" :size="16"
            /></a>
            <button
              v-if="p.status === 'draft'"
              type="button"
              class="relative z-10 grid size-8 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 max-md:size-11"
              :aria-label="`Delete draft: ${line(p)}`"
              @click="remove(p)"
            >
              <Icon name="x" :size="16" />
            </button>
          </span>
        </li>
      </ul>
    </div>

    <!-- Grid: equal 4:5 tiles; details on hover or focus. -->
    <ul v-else-if="view === 'grid'" class="grid grid-cols-2 gap-3 pt-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
      <li v-for="p in rows" :key="p.id" class="group relative min-w-0">
        <RouterLink
          :to="{ name: 'post', params: { id: p.id } }"
          class="block rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          :aria-label="describe(p)"
          @mouseenter="show(p, $event)"
          @mouseleave="hide"
          @focus="show(p, $event)"
          @blur="hide"
        >
          <img
            v-if="p.imageId && p.kind !== 'text'"
            :src="aiImageUrl(p.imageId)"
            alt=""
            loading="lazy"
            class="aspect-[4/5] w-full rounded-md bg-black object-cover ring-accent transition-shadow group-hover:ring-2"
          />
          <span v-else class="grid aspect-[4/5] w-full place-items-center rounded-md bg-raised text-fg-3 ring-accent group-hover:ring-2"><span class="flex flex-col items-center gap-1"><Icon :name="p.kind === 'text' ? 'edit' : 'image'" :size="24" /><span v-if="p.kind === 'text'" class="text-cap">Text</span></span></span>
          <p class="mt-2 truncate text-small" :class="hasText(p) ? 'text-fg' : 'text-fg-3'">{{ line(p) }}</p>
          <p class="mt-0.5 flex items-center gap-1.5 text-cap">
            <ModelLogo v-if="modelLabel(p)" :provider="provider(p)" :size="16" />
            <span class="min-w-0 flex-1 truncate text-fg-3">{{ modelLabel(p) ?? (p.summary.uploaded ? "Uploaded" : time(p)) }}</span>
            <span v-if="cost(p)" class="tnum font-medium text-fg">{{ cost(p) }}</span>
          </p>
        </RouterLink>
        <button v-if="p.status === 'draft'" type="button" :class="DELETE_ON_TILE" :aria-label="`Delete draft: ${line(p)}`" @click="remove(p)">
          <span class="grid size-8 place-items-center rounded-full bg-black/65 text-white transition-colors group-hover/del:bg-black/90"><Icon name="x" :size="16" /></span>
        </button>
      </li>
    </ul>

    <!-- Masonry: cards at each image's own shape. -->
    <div v-else ref="masonryEl" class="flex items-start gap-3 pt-3 sm:gap-4">
      <ul v-for="(col, ci) in columns" :key="ci" class="flex min-w-0 flex-1 flex-col gap-3 sm:gap-4">
        <li v-for="p in col" :key="p.id" class="group relative">
          <RouterLink
            :to="{ name: 'post', params: { id: p.id } }"
            class="block overflow-hidden rounded-md bg-surface ring-accent transition-shadow group-hover:ring-2 focus-visible:ring-2"
            :aria-label="describe(p)"
            @mouseenter="show(p, $event)"
            @mouseleave="hide"
            @focus="show(p, $event)"
            @blur="hide"
          >
            <img
              v-if="p.imageId && p.kind !== 'text'"
              :src="aiImageUrl(p.imageId)"
              alt=""
              loading="lazy"
              class="w-full bg-black object-cover"
              :style="{ aspectRatio: p.aspect.replace(':', ' / ') }"
            />
            <span v-else class="grid w-full place-items-center bg-raised text-fg-3" :style="{ aspectRatio: p.aspect.replace(':', ' / ') }"><span class="flex flex-col items-center gap-1"><Icon :name="p.kind === 'text' ? 'edit' : 'image'" :size="24" /><span v-if="p.kind === 'text'" class="text-cap">Text</span></span></span>
            <div class="space-y-1.5 px-3 pt-2.5 pb-3">
              <p class="line-clamp-3 text-small max-sm:line-clamp-2" :class="hasText(p) ? 'text-fg' : 'text-fg-3'">{{ line(p) }}</p>
              <p class="flex items-center gap-1.5 text-cap">
                <ModelLogo v-if="modelLabel(p)" :provider="provider(p)" :size="16" />
                <span class="min-w-0 flex-1 truncate text-fg-3">{{ modelLabel(p) ?? (p.summary.uploaded ? "Uploaded" : "") }}</span>
                <span v-if="cost(p)" class="tnum font-medium text-fg">{{ cost(p) }}</span>
              </p>
              <p class="truncate text-cap text-fg-3 max-sm:hidden">
                {{
                  [
                    p.summary.imagesMade ? `${p.summary.imagesMade} image${p.summary.imagesMade === 1 ? "" : "s"}` : null,
                    p.summary.characterName,
                    p.summary.byName,
                    time(p),
                  ]
                    .filter(Boolean)
                    .join(" · ")
                }}
              </p>
            </div>
          </RouterLink>
          <button v-if="p.status === 'draft'" type="button" :class="DELETE_ON_TILE" :aria-label="`Delete draft: ${line(p)}`" @click="remove(p)">
            <span class="grid size-8 place-items-center rounded-full bg-black/65 text-white transition-colors group-hover/del:bg-black/90"><Icon name="x" :size="16" /></span>
          </button>
        </li>
      </ul>
    </div>

    <PostHoverCard v-if="view !== 'list'" :post="hover?.post ?? null" :anchor="hover?.el ?? null" />

    <StatusBar v-if="loaded && rows.length && (totals.images || totals.priced)">
      <p class="tnum min-w-0 truncate">
        {{ totals.images }} image{{ totals.images === 1 ? "" : "s" }} made<template v-if="totals.priced"> · {{ usd(totals.cost) }} AI image spend</template> on these
        {{ rows.length }} {{ { posted: "posts", scheduled: "scheduled posts", draft: "drafts" }[tab] }}
      </p>
    </StatusBar>
  </template>
</template>
