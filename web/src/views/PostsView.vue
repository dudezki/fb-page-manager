<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { aiImageUrl, api, type PhotoPost, type PhotoPostListItem } from "../api";
import Icon, { type IconName } from "../components/Icon.vue";
import ModelLogo from "../components/ModelLogo.vue";
import PostHoverCard from "../components/PostHoverCard.vue";
import { ago, usd, when } from "../format";
import { modelById } from "../lib/imageModels";
import { useAppStore } from "../stores/app";

/**
 * Photo posts made in this app for the selected Page: drafts (saved as you work), scheduled, and already on Facebook.
 * Three views of the same list, remembered on this device: a detailed List, a Grid of equal tiles, and Masonry
 * cards at each image's own shape. Model, image count and AI cost come from the images made for each post.
 */
const store = useAppStore();
const router = useRouter();
const page = computed(() => store.selectedPage);

const posts = ref<PhotoPostListItem[]>([]);
const loaded = ref(false);
const error = ref<string | null>(null);
const tab = ref<PhotoPost["status"]>("draft");
/** Scheduled only shows while something is scheduled. */
const tabs = computed(() => [
  { key: "draft" as const, label: "Drafts" },
  ...(count("scheduled") ? [{ key: "scheduled" as const, label: "Scheduled" }] : []),
  { key: "posted" as const, label: "Posted" },
]);
const count = (k: PhotoPost["status"]) => posts.value.filter((p) => p.status === k).length;
const rows = computed(() => posts.value.filter((p) => p.status === tab.value));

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

async function load() {
  const p = page.value;
  if (!p) return;
  loaded.value = false;
  error.value = null;
  try {
    posts.value = (await api.photoPosts(p.id)).posts;
    // Open on what's there: drafts first, then scheduled, then posted.
    if (!count(tab.value)) tab.value = (["draft", "scheduled", "posted"] as const).find((k) => count(k)) ?? "draft";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loaded.value = true;
  }
}
watch(() => page.value?.id, load, { immediate: true });

const creating = ref(false);
async function newPost() {
  if (!page.value || creating.value) return;
  creating.value = true;
  try {
    const { post } = await api.createDraft(page.value.id);
    await router.push({ name: "post", params: { id: post.id } });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    creating.value = false;
  }
}

async function remove(p: PhotoPost) {
  if (!confirm("Delete this draft and its images? This can't be undone.")) return;
  try {
    await api.deleteDraft(p.id);
    hover.value = null;
    posts.value = posts.value.filter((x) => x.id !== p.id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

/** On a tile's top right corner: on hover or keyboard focus, always there on touch screens. Beside the link, not inside it. */
const DELETE_ON_TILE =
  "group/del absolute top-1 right-1 z-10 grid size-10 place-items-center rounded-full transition-opacity focus-visible:opacity-100 max-md:size-[44px] md:opacity-0 md:group-hover:opacity-100 [@media(hover:none)]:!opacity-100";

/** The post's one line: the caption, else what the photo shows, else that it's empty. */
const line = (p: PhotoPost) => (p.caption.trim() || p.prompt.trim() || "Empty draft").split("\n")[0];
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
  <header class="mb-4 flex flex-wrap items-end gap-3 md:mb-5">
    <h1 class="flex-1 text-page font-semibold">Posts</h1>
    <button class="btn btn-primary max-md:h-11" :disabled="!page || creating" @click="newPost"><Icon name="square-plus" /> {{ creating ? "Starting…" : "New post" }}</button>
  </header>

  <p v-if="!page" class="text-small text-fg-3">Connect a Page in Settings first.</p>
  <p v-if="error" role="alert" class="mb-4 rounded-md bg-bad-soft px-3 py-2 text-small text-bad">{{ error }}</p>

  <template v-if="page">
    <div class="mb-2 flex items-center gap-3 border-b border-line">
      <div role="tablist" aria-label="Post status" class="flex flex-1 gap-1">
        <button
          v-for="t in tabs"
          :key="t.key"
          role="tab"
          :aria-selected="tab === t.key"
          class="-mb-px flex h-9 items-center gap-1.5 border-b-2 px-3 text-small max-md:h-11"
          :class="tab === t.key ? 'border-accent font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg'"
          @click="tab = t.key"
        >
          {{ t.label }}
          <span v-if="loaded" class="tnum text-cap text-fg-3">{{ count(t.key) }}</span>
        </button>
      </div>
      <div role="group" aria-label="View" class="mb-1.5 flex rounded-md border border-line-strong p-0.5">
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
    </div>

    <ul v-if="!loaded" class="divide-y divide-line" aria-hidden="true">
      <li v-for="i in 3" :key="i" class="flex items-center gap-3 py-2.5"><span class="bone size-10 rounded" /><span class="bone h-4 w-2/3 rounded" /></li>
    </ul>

    <p v-else-if="!rows.length" class="py-6 text-small text-fg-3">
      {{ tab === "draft" ? "No drafts. Start one with New post." : `Nothing posted to ${page.name} from here yet.` }}
    </p>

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
            <img v-if="p.imageId" :src="aiImageUrl(p.imageId)" alt="" loading="lazy" class="size-10 shrink-0 rounded bg-black object-cover" />
            <span v-else class="grid size-10 shrink-0 place-items-center rounded bg-raised text-fg-3"><Icon name="image" :size="18" /></span>
            <div class="min-w-0 flex-1">
              <!-- The row is the link; the stretched pseudo-element makes the whole row clickable. -->
              <RouterLink
                :to="{ name: 'post', params: { id: p.id } }"
                class="block truncate text-body after:absolute after:inset-0"
                :class="hasText(p) ? 'text-fg' : 'text-fg-3'"
                :aria-label="describe(p)"
                >{{ line(p) }}</RouterLink
              >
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
            v-if="p.imageId"
            :src="aiImageUrl(p.imageId)"
            alt=""
            loading="lazy"
            class="aspect-[4/5] w-full rounded-md bg-black object-cover ring-accent transition-shadow group-hover:ring-2"
          />
          <span v-else class="grid aspect-[4/5] w-full place-items-center rounded-md bg-raised text-fg-3 ring-accent group-hover:ring-2"><Icon name="image" :size="24" /></span>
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
              v-if="p.imageId"
              :src="aiImageUrl(p.imageId)"
              alt=""
              loading="lazy"
              class="w-full bg-black object-cover"
              :style="{ aspectRatio: p.aspect.replace(':', ' / ') }"
            />
            <span v-else class="grid w-full place-items-center bg-raised text-fg-3" :style="{ aspectRatio: p.aspect.replace(':', ' / ') }"><Icon name="image" :size="24" /></span>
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

    <!-- Docked status bar: pinned to the bottom of the content column (above the phone tab bar), full width,
         whatever the list's length. The spacer keeps the last row clear of it. -->
    <template v-if="loaded && rows.length && (totals.images || totals.priced)">
      <div class="h-14" aria-hidden="true" />
      <footer
        class="fixed inset-x-0 bottom-[calc(61px+env(safe-area-inset-bottom))] z-20 border-t border-line bg-sidebar md:bottom-0 md:left-[240px]"
      >
        <p class="tnum mx-auto max-w-[1240px] truncate px-4 py-2.5 text-cap text-fg-3 md:px-6 lg:px-8">
          {{ totals.images }} image{{ totals.images === 1 ? "" : "s" }} made<template v-if="totals.priced"> · {{ usd(totals.cost) }} AI image spend</template> on these
          {{ rows.length }} {{ { posted: "posts", scheduled: "scheduled posts", draft: "drafts" }[tab] }}
        </p>
      </footer>
    </template>
  </template>
</template>
