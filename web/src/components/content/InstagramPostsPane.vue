<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { duration, num, whenShort } from "../../format";
import { instagramApi, plannedPage, postTitle, type AccountPost, type AccountPosts, type PlannedPost, type Rights } from "../../lib/instagramApi";
import { matches, wordsOf } from "../../lib/search";
import { useAppStore } from "../../stores/app";
import { useInstagramStore } from "../../stores/instagram";
import EmptyState from "../EmptyState.vue";
import FacebookIcon from "../FacebookIcon.vue";
import Icon, { type IconName } from "../Icon.vue";
import InstagramIcon from "../InstagramIcon.vue";
import Modal from "../Modal.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import VideosSkeleton from "../skeletons/VideosSkeleton.vue";
import StatusBar from "../StatusBar.vue";
import VideoDialog from "../VideoDialog.vue";
import VideoPlayer from "../VideoPlayer.vue";
import InstagramPostDrawer from "./InstagramPostDrawer.vue";

/**
 * Content › Published › Instagram (Figma 101 A): every Reel and photo on the selected Page's account, posted from here or
 * not, with Instagram's own numbers. Read from Instagram each time. The row is the link: it opens the post, where its
 * comments are turned on or off and it can be deleted. A list or masonry cards, by the same choice as the other places.
 * Super admin only: the host shows this where the Page has an account, and draws the chips and the search box.
 */
const props = defineProps<{ query: string; type: "all" | "reels" | "photos"; /** Videos that wait for their time on Instagram, soonest first, already narrowed to the search. */ planned: PlannedPost[] }>();
const emit = defineEmits<{ clear: []; /** One was sent early, so what waits has changed. */ sent: [] }>();
const store = useAppStore();
const page = computed(() => store.selectedPage);

const posts = ref<AccountPost[]>([]);
const account = ref<AccountPosts["account"]>(null);
const rights = ref<Rights>({ numbers: true, comments: false, remove: false });
const reconnect = ref(false);
const next = ref<string | null>(null);
/** A fresh list, not "Load more": the only case that shows the skeleton. */
const fresh = ref(true);
const loading = ref(false);
const error = ref<string | null>(null);
/** The error is about the next page, so it is told at the bottom, where the person is. */
const moreFailed = ref(false);
const skeleton = useSkeleton(fresh);
const playingId = ref<string | null>(null);
/** The card whose player hid its controls; the card's own labels go with them. */
const quietId = ref<string | null>(null);
const dialogFor = ref<AccountPost | null>(null);
const opened = ref<AccountPost | null>(null);
/** Counts up when the Page changes, so a late answer for the previous one is dropped. */
let run = 0;

async function load(more = false) {
  const id = page.value?.id;
  if (!id || (more && (loading.value || !next.value))) return;
  const mine = more ? run : ++run;
  if (!more) {
    fresh.value = true;
    posts.value = [];
    next.value = null;
    playingId.value = null;
    dialogFor.value = opened.value = asking.value = null;
  }
  loading.value = true;
  error.value = null;
  moreFailed.value = false;
  try {
    const r = await instagramApi.posts(id, more ? (next.value ?? undefined) : undefined);
    if (mine !== run) return;
    account.value = r.account;
    reconnect.value = r.reconnect;
    rights.value = r.rights;
    const have = new Set(posts.value.map((p) => p.id));
    posts.value = more ? [...posts.value, ...r.posts.filter((p) => !have.has(p.id))] : r.posts;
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

// ---- Type and search. Instagram can't be asked for either, so both narrow what is loaded. ---------------
const words = computed(() => wordsOf(props.query));
const searching = computed(() => words.value.length > 0);
const typed = computed(() => props.type !== "all");
const narrowed = computed(() => searching.value || typed.value);
const shown = computed(() => posts.value.filter((p) => (!typed.value || (p.kind === "photo") === (props.type === "photos")) && matches(words.value, p.caption)));
const kindName = computed(() => (props.type === "all" ? "posts" : props.type === "photos" ? "photos" : "Reels"));
/** A few pages per press: each post's views are a request of their own. */
const PAGES_PER_SEARCH = 4;
const looking = ref(false);
async function searchOlder() {
  if (looking.value) return;
  looking.value = true;
  const mine = run;
  const before = shown.value.length;
  for (let i = 0; i < PAGES_PER_SEARCH && next.value && mine === run && narrowed.value && shown.value.length === before && !error.value; i++) await load(true);
  looking.value = false;
}
// A search or type with nothing among the loaded ones looks further by itself, once.
watch([narrowed, () => props.type, () => fresh.value], () => narrowed.value && !fresh.value && !shown.value.length && next.value && void searchOlder());
// Another type deals the cards again, which would cut a playing video off.
watch(() => props.type, () => (playingId.value = null));

// ---- Waiting for their time: on top, with Post now (as on the Facebook side, Figma 71) --------------------
/** Sent from here just now. The server uploads it in the background, so it keeps its place until Instagram has it. */
const sending = ref<PlannedPost[]>([]);
const problems = ref<Record<string, string>>({});
const waiting = computed(() => {
  if (props.type === "photos") return [];
  const mine = new Set(sending.value.map((p) => p.id));
  return [...sending.value, ...props.planned.filter((p) => !mine.has(p.id))];
});
const HELD = { reconnect: "Reconnect the Page", off: "Instagram is switched off", limit: "Daily limit reached" } as const;
const now = ref(Date.now());
const clock = setInterval(() => (now.value = Date.now()), 20_000);
onBeforeUnmount(() => clearInterval(clock));
const isSending = (p: PlannedPost) => sending.value.some((x) => x.id === p.id);
/** "held": nothing to press, because the server wouldn't send it, or it is going up by itself. One that failed on its way can be tried again. */
const stateOf = (p: PlannedPost) => (isSending(p) ? (problems.value[p.id] ? "ready" : "posting") : p.problem || Date.parse(p.publishAt) <= now.value ? "held" : "ready");
const note = (p: PlannedPost) => (isSending(p) ? (problems.value[p.id] ? "Not posted" : "Sending to Instagram") : p.problem ? `${HELD[p.problem]} · ${whenShort(p.publishAt)}` : `Goes live ${whenShort(p.publishAt)}`);
/** What the question is about, still drawn while it closes. */
const postAsk = ref<PlannedPost | null>(null);
const postOpen = ref(false);
const busy = ref(false);
function askPost(p: PlannedPost) {
  postAsk.value = p;
  postOpen.value = true;
}
const uploads = useInstagramStore();
async function postNow() {
  const p = postAsk.value;
  const pageId = page.value?.id;
  if (!p || !pageId || busy.value) return;
  const again = isSending(p);
  const { videoId, batchId } = p.video;
  busy.value = true;
  try {
    if (videoId) await (again ? instagramApi.retryVideo({ pageId, videoId }) : instagramApi.change({ pageId, videoId }, { publishAt: null }));
    else await (again ? instagramApi.retry(batchId!) : instagramApi.changeMovie(batchId!, { publishAt: null }));
    delete problems.value[p.id];
    if (!again && page.value?.id === pageId) sending.value = [...sending.value, p];
    void uploads.check();
    emit("sent");
  } catch (e) {
    problems.value[p.id] = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
    postOpen.value = false;
  }
}
watch(
  () => uploads.uploads,
  (list) => {
    for (const p of [...sending.value]) {
      const u = list.find((x) => x.id === p.id);
      if (u?.status === "done") {
        sending.value = sending.value.filter((x) => x.id !== p.id);
        void addNewest();
      } else if (u && ["failed", "refused", "cancelled"].includes(u.status)) problems.value[p.id] = u.error ?? "It didn’t go up. Open it to see why.";
    }
  },
);
/** The Reel that just went up, put on top without emptying the list. */
async function addNewest() {
  const id = page.value?.id;
  const mine = run;
  const r = id ? await instagramApi.posts(id).catch(() => null) : null;
  if (!r || mine !== run) return;
  const have = new Set(posts.value.map((p) => p.id));
  posts.value = [...r.posts.filter((p) => !have.has(p.id)), ...posts.value];
  if (r.account) account.value = r.account;
}

// ---- Layout: the same choice as the other places, remembered on this device ------------------------------
type Layout = "list" | "cards";
const LAYOUTS: { v: Layout; l: string; icon: IconName }[] = [
  { v: "list", l: "List", icon: "list" },
  { v: "cards", l: "Cards", icon: "cards" },
];
const layout = ref<Layout>(localStorage.getItem("videosLayout") === "list" ? "list" : "cards");
watch(layout, (v) => (localStorage.setItem("videosLayout", v), (playingId.value = null)));

// Masonry, by the Facebook side's rule: dealt across columns in order. Phones always get two.
const gridEl = ref<HTMLElement | null>(null);
const cols = ref(3);
const fitCols = (width: number) => (cols.value = Math.max(width >= 300 ? 2 : 1, Math.min(5, Math.floor(width / 240))));
let gridObserver: ResizeObserver | undefined;
watch(
  gridEl,
  (el) => {
    gridObserver?.disconnect();
    if (!el) return;
    fitCols(el.clientWidth);
    gridObserver = new ResizeObserver((entries) => entries[0]?.contentRect.width && fitCols(entries[0].contentRect.width));
    gridObserver.observe(el);
  },
  { flush: "post" },
);
const columns = computed(() => {
  const out: (AccountPost | PlannedPost)[][] = Array.from({ length: cols.value }, () => []);
  [...waiting.value, ...shown.value].forEach((p, i) => out[i % cols.value]!.push(p));
  return out;
});
/** Reels stand upright; a photo keeps its own shape, known once its picture is here. */
const shapes = ref<Record<string, number>>({});
function onShape(p: AccountPost, e: Event) {
  const i = e.target as HTMLImageElement;
  if (p.kind !== "reel" && i.naturalWidth) shapes.value[p.id] = Math.max(9 / 16, Math.min(1.91, i.naturalWidth / i.naturalHeight));
}
const shapeOf = (p: AccountPost) => (p.kind === "reel" ? 9 / 16 : (shapes.value[p.id] ?? 4 / 5));

// ---- A post -----------------------------------------------------------------------------------------------
const thisYear = new Date().getFullYear();
const day = (iso: string | null, year = false) => {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...((year || d.getFullYear() !== thisYear) && { year: "numeric" }) });
};
const kindOf = (p: AccountPost) => (p.kind === "reel" ? "Reel" : p.kind === "video" ? "Video" : p.items > 1 ? `Photo · ${p.items} pictures` : "Photo");
const about = (p: AccountPost) => [p.durationSec === null ? null : duration(p.durationSec), kindOf(p)].filter(Boolean).join(" · ");
const figure = (n: number | null) => (n === null ? "–" : num(n));
const NUMBERS = [
  { key: "views", label: "Views", one: "view", many: "views", icon: "eye" },
  { key: "likes", label: "Likes", one: "like", many: "likes", icon: "heart" },
  { key: "comments", label: "Comments", one: "comment", many: "comments", icon: "comment" },
] as const;
const counted = (p: AccountPost) => NUMBERS.filter((n) => p[n.key] !== null).map((n) => ({ ...n, value: p[n.key]! }));
const say = (n: { value: number; one: string; many: string }) => `${num(n.value)} ${n.value === 1 ? n.one : n.many}`;
const facebookTo = (p: AccountPost) =>
  p.facebook?.batchId
    ? { is: "RouterLink", to: { name: "batch", params: { id: p.facebook.batchId } } }
    : p.facebook?.videoId
      ? { is: "a", href: `https://www.facebook.com/${encodeURIComponent(p.facebook.videoId)}`, target: "_blank", rel: "noopener noreferrer" }
      : null;
/** Instagram gives no file for some Reels with licensed music: those are watched there. */
const onlyThere = (p: AccountPost) => p.kind !== "photo" && !p.playable && !!p.url;
const playLink = (p: AccountPost) => (signal: AbortSignal) => instagramApi.playPost(page.value!.id, p.id, signal);
const changed = (now: AccountPost) => (posts.value = posts.value.map((p) => (p.id === now.id ? { ...now, views: now.views ?? p.views } : p)));

// ---- Deleting: asked once, from the row or from the open post ---------------------------------------------
const asking = ref<AccountPost | null>(null);
/** What the question is about, still drawn while it closes. */
const goner = ref<AccountPost | null>(null);
const deleting = ref(false);
const deleteError = ref<string | null>(null);
function askDelete(p: AccountPost) {
  goner.value = asking.value = p;
  deleteError.value = null;
}
const nameOf = (p: AccountPost) => (p.kind === "reel" ? "Reel" : p.kind === "video" ? "video" : p.items > 1 ? "post" : "photo");
const leaves = computed(() => {
  const p = goner.value;
  if (!p) return "";
  const has = counted(p).filter((n) => n.key !== "likes" && n.value).map(say);
  return `It leaves @${account.value?.username} for good${has.length ? `, with its ${has.join(" and ")}` : ""}. This can’t be undone.${p.facebook ? " The Facebook post stays." : ""}`;
});
/** Said in the status bar: the deleted post's row is gone. */
const gone = ref<string | null>(null);
let goneTimer: number | undefined;
async function remove() {
  const p = asking.value;
  if (!p || deleting.value || !page.value) return;
  const mine = run;
  deleting.value = true;
  deleteError.value = null;
  try {
    await instagramApi.deletePost(page.value.id, p.id);
    if (mine !== run) return;
    asking.value = opened.value = null;
    posts.value = posts.value.filter((x) => x.id !== p.id);
    if (account.value?.posts) account.value = { ...account.value, posts: account.value.posts - 1 };
    gone.value = p.facebook ? "Deleted from Instagram · the Facebook post is unchanged" : "Deleted from Instagram";
    clearTimeout(goneTimer);
    goneTimer = window.setTimeout(() => (gone.value = null), 8000);
  } catch (e) {
    if (mine === run) deleteError.value = e instanceof Error ? e.message : String(e);
  } finally {
    deleting.value = false;
  }
}
onBeforeUnmount(() => {
  gridObserver?.disconnect();
  clearTimeout(goneTimer);
});
watch(() => page.value?.id, () => ((sending.value = []), (problems.value = {}), (postOpen.value = false), void load()), { immediate: true });

const checked = computed(() => `${posts.value.length.toLocaleString()} ${posts.value.length === 1 ? "post" : "posts"}`);
const matchCount = computed(() => `${shown.value.length.toLocaleString()} ${shown.value.length === 1 ? "match" : "matches"}`);
const totals = computed(() => {
  const a = account.value;
  if (!a) return "";
  const s = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
  return [`@${a.username}`, a.followers === null ? null : s(a.followers, "follower", "followers"), a.posts === null ? null : s(a.posts, "post", "posts")].filter(Boolean).join(" · ");
});
const settingsTo = computed(() => ({ name: "settings-page", params: { pageId: page.value?.id ?? "" }, hash: "#instagram" }));
/** Without the permission for numbers there is no Views column. */
const COLS = computed(() =>
  rights.value.numbers
    ? "md:grid md:grid-cols-[56px_minmax(0,1fr)_72px_72px] lg:grid-cols-[56px_minmax(0,1fr)_96px_72px_64px_84px_88px] md:items-center md:gap-4"
    : "md:grid md:grid-cols-[56px_minmax(0,1fr)_72px_72px] lg:grid-cols-[56px_minmax(0,1fr)_96px_64px_84px_88px] md:items-center md:gap-4",
);
</script>

<template>
  <div>
    <!-- The host's filter row keeps a place for this at its right end. -->
    <Teleport defer to="#content-tools">
      <div role="group" aria-label="Layout" class="flex rounded-md border border-line-strong p-0.5">
        <button
          v-for="o in LAYOUTS"
          :key="o.v"
          type="button"
          class="grid h-7 w-8 place-items-center rounded-sm transition-colors max-md:h-[38px] max-md:w-[40px]"
          :class="layout === o.v ? 'bg-hover text-fg' : 'text-fg-3 hover:text-fg'"
          :aria-pressed="layout === o.v"
          :aria-label="`${o.l} view`"
          :title="`${o.l} view`"
          @click="layout = o.v"
        >
          <Icon :name="o.icon" />
        </button>
      </div>
    </Teleport>

    <VideosSkeleton v-if="skeleton && layout === 'cards'" layout="cards" :reels="type !== 'photos'" label="Loading the account’s posts" />
    <SkeletonRegion v-else-if="skeleton" label="Loading the account’s posts">
      <div v-for="i in 6" :key="i" class="flex items-center gap-4 border-b border-line py-2.5 max-md:gap-3">
        <span class="bone h-[70px] w-14 shrink-0 rounded-md" />
        <span class="flex min-w-0 flex-1 flex-col gap-2">
          <span class="bone h-3" :style="{ width: `${220 - i * 18}px`, maxWidth: '100%' }" />
          <span class="bone h-3 w-16" />
        </span>
        <span class="bone h-3 w-10 max-md:hidden" />
      </div>
    </SkeletonRegion>

    <!-- One line and one action -->
    <div v-else-if="reconnect" class="flex min-h-[min(40dvh,280px)] flex-col items-center justify-center gap-3 px-4 text-center">
      <p class="flex items-center gap-2 text-small"><Icon name="alert" class="shrink-0 text-warn" /> Instagram needs the Page reconnected.</p>
      <RouterLink :to="{ name: 'settings-connect' }" class="btn btn-secondary max-md:h-[44px]">Reconnect the Page</RouterLink>
    </div>
    <div v-else-if="error && !moreFailed" class="flex min-h-[min(40dvh,280px)] flex-col items-center justify-center gap-3 px-4 text-center" role="alert">
      <p class="flex items-center gap-2 text-small text-bad"><Icon name="alert" class="shrink-0" /> {{ error }}</p>
      <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="load()">Try again</button>
    </div>

    <template v-else-if="!fresh">
      <p v-if="!rights.numbers && posts.length" class="flex flex-wrap items-center gap-x-3 pb-2 text-small text-fg-2">
        Allow insights to see views here.
        <RouterLink :to="settingsTo" class="inline-flex items-center font-medium text-accent hover:underline max-md:min-h-[44px]">Open Settings</RouterLink>
      </p>

      <template v-if="(shown.length || waiting.length) && layout === 'list'">
        <div class="hidden border-b border-line py-2 text-cap text-fg-3" :class="COLS" aria-hidden="true">
          <span />
          <span>Post</span>
          <span class="max-lg:hidden">Published</span>
          <span v-if="rights.numbers" class="text-right">Views</span>
          <span class="text-right" :class="rights.numbers && 'max-lg:hidden'">Likes</span>
          <span class="text-right max-lg:hidden">Comments</span>
          <span />
        </div>
        <ul>
          <!-- Waiting for their time: on top, soonest first, as on the Facebook side. -->
          <li v-for="p in waiting" :key="p.id" class="relative items-center gap-4 border-b border-line py-2.5 hover:bg-surface max-md:flex max-md:flex-wrap max-md:gap-3 md:grid md:grid-cols-[56px_minmax(0,1fr)_auto]">
            <span class="grid h-[70px] w-14 shrink-0 place-items-center overflow-hidden rounded-md bg-raised text-fg-3">
              <img v-if="p.video.thumbnail" :src="p.video.thumbnail" alt="" loading="lazy" referrerpolicy="no-referrer" class="size-full object-cover" />
              <Icon v-else name="image" />
            </span>
            <div class="min-w-0 flex-1">
              <RouterLink :to="plannedPage(p.video)" class="block truncate text-small font-medium text-fg outline-offset-2 after:absolute after:inset-0 after:content-[''] max-md:line-clamp-2 max-md:text-body max-md:whitespace-normal max-md:wrap-anywhere">{{ p.video.title }}</RouterLink>
              <p class="tnum mt-0.5 text-cap font-medium text-warn">{{ note(p) }}</p>
              <p v-if="problems[p.id]" role="alert" class="mt-0.5 text-cap text-bad">{{ problems[p.id] }}</p>
            </div>
            <div class="relative z-10 flex shrink-0 items-center gap-4 pr-2 max-md:w-full max-md:justify-between max-md:pr-0">
              <span class="scheduled-tag"><Icon name="clock" :size="14" /> Scheduled</span>
                <p v-if="stateOf(p) === 'posting'" class="flex h-8 items-center gap-2 text-small text-fg-2" role="status"><span class="spinner" aria-hidden="true" /> Posting…</p>
                <button v-else-if="stateOf(p) === 'ready'" type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" :disabled="busy" aria-haspopup="dialog" :aria-label="`${problems[p.id] ? 'Try again' : 'Post now'}: ${p.video.title}`" @click="askPost(p)">{{ problems[p.id] ? "Try again" : "Post now" }}</button>
            </div>
          </li>
          <li v-for="p in shown" :key="p.id" class="group relative border-b border-line py-2.5 hover:bg-surface max-md:flex max-md:gap-3" :class="COLS">
            <span class="relative block h-[70px] w-14 shrink-0 overflow-hidden rounded-md bg-raised">
              <img v-if="p.thumbnail" :src="p.thumbnail" alt="" loading="lazy" referrerpolicy="no-referrer" class="size-full object-cover" />
              <span v-else class="grid size-full place-items-center text-fg-3"><Icon name="image" /></span>
              <button v-if="p.playable" type="button" class="absolute inset-0 z-10 grid place-items-center text-white transition-colors hover:bg-black/35 focus-visible:bg-black/35" aria-haspopup="dialog" :aria-label="`Play ${postTitle(p)}`" @click="dialogFor = p">
                <span class="grid size-8 place-items-center rounded-full bg-black/60"><Icon name="play" :size="14" /></span>
              </button>
              <a v-else-if="onlyThere(p)" :href="p.url!" target="_blank" rel="noopener noreferrer" class="absolute inset-0 z-10 grid place-items-center text-white transition-colors hover:bg-black/35 focus-visible:bg-black/35" :aria-label="`Watch ${postTitle(p)} on Instagram`" title="Watch on Instagram">
                <span class="grid size-8 place-items-center rounded-full bg-black/60"><Icon name="arrow-up-right" :size="14" /></span>
              </a>
            </span>
            <div class="min-w-0 flex-1">
              <!-- The row is the link: its whole area opens the post. -->
              <button type="button" class="block max-w-full truncate text-left text-small font-medium text-fg outline-offset-2 after:absolute after:inset-0 after:content-[''] max-md:line-clamp-2 max-md:text-body max-md:whitespace-normal max-md:wrap-anywhere" aria-haspopup="dialog" @click="opened = p">{{ postTitle(p) }}</button>
              <p class="tnum truncate text-cap text-fg-3 max-md:mt-0.5">{{ about(p) }}<span class="lg:hidden"> · {{ day(p.createdAt) }}</span></p>
              <p v-if="counted(p).length" class="tnum mt-0.5 text-cap text-fg-3 md:hidden">{{ counted(p).map(say).join(" · ") }}</p>
              <p v-if="!p.commentsOn" class="mt-0.5 text-cap text-fg-2">Comments off</p>
              <component :is="facebookTo(p)!.is" v-if="facebookTo(p)" v-bind="facebookTo(p)!" class="relative z-10 inline-flex min-h-[44px] items-center gap-1.5 text-cap text-fg-2 md:hidden" :aria-label="`${postTitle(p)}: also on Facebook. Open that post`"><FacebookIcon /> Facebook</component>
            </div>
            <span class="tnum text-small text-fg max-lg:hidden">{{ day(p.createdAt) }}</span>
            <span v-if="rights.numbers" class="tnum text-right text-small max-md:hidden" :class="p.views === null ? 'text-fg-3' : 'text-fg'">{{ figure(p.views) }}</span>
            <span class="tnum text-right text-small" :class="[p.likes === null ? 'text-fg-3' : 'text-fg', rights.numbers ? 'max-lg:hidden' : 'max-md:hidden']">{{ figure(p.likes) }}</span>
            <span class="tnum text-right text-small max-lg:hidden" :class="p.comments === null ? 'text-fg-3' : 'text-fg'">{{ figure(p.comments) }}</span>
            <span class="flex justify-end max-md:hidden">
              <component :is="facebookTo(p)!.is" v-if="facebookTo(p)" v-bind="facebookTo(p)!" class="relative z-10 inline-flex items-center gap-1.5 text-cap text-fg-2 hover:text-fg hover:underline" :aria-label="`${postTitle(p)}: also on Facebook. Open that post`"><FacebookIcon /> Facebook</component>
            </span>
            <!-- With a mouse the tools lie over the row's right edge and wait for hover or keyboard focus. On touch screens the open post has both. -->
            <div class="pointer-events-none absolute inset-y-0 right-0 z-10 hidden items-center gap-1.5 bg-[linear-gradient(to_right,transparent,var(--color-surface)_2.5rem)] pr-2 pl-14 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none hoverable:flex">
              <a v-if="p.url" :href="p.url" target="_blank" rel="noopener noreferrer" class="btn btn-secondary pointer-events-auto h-8 text-small" :aria-label="`View ${postTitle(p)} on Instagram`">View on Instagram <Icon name="arrow-up-right" :size="14" /></a>
              <button v-if="rights.remove" type="button" class="btn btn-secondary pointer-events-auto h-8 text-small text-bad" aria-haspopup="dialog" :aria-label="`Delete ${postTitle(p)} from Instagram`" @click="askDelete(p)">Delete</button>
            </div>
          </li>
        </ul>
      </template>

      <!-- Masonry cards, as on the Facebook side (Figma 74): the picture is the card and its details lie over its foot. -->
      <div v-else-if="shown.length || waiting.length" ref="gridEl" role="list" class="fade-in flex items-start gap-4 max-md:gap-2.5">
        <div v-for="(col, ci) in columns" :key="ci" role="presentation" class="flex min-w-0 flex-1 flex-col gap-4 max-md:gap-2.5">
          <template v-for="p in col" :key="p.id">
          <article v-if="'publishAt' in p" role="listitem" class="panel relative">
            <div class="relative w-full overflow-hidden rounded-[9px] bg-black" :class="problems[p.id] ? 'min-h-72' : 'min-h-[204px]'" :style="{ aspectRatio: p.video.format === 'video' ? 16 / 9 : 9 / 16 }">
              <img v-if="p.video.thumbnail" :src="p.video.thumbnail" alt="" loading="lazy" referrerpolicy="no-referrer" class="absolute inset-0 size-full object-cover" />
              <span v-else class="absolute inset-x-0 top-1/4 flex flex-col items-center gap-1 text-cap text-fg-3"><Icon name="image" /> No picture</span>
              <RouterLink :to="plannedPage(p.video)" tabindex="-1" aria-hidden="true" class="absolute inset-0" />
              <span class="scheduled-tag pointer-events-none absolute top-2 left-2"><Icon name="clock" :size="14" /> Scheduled</span>
              <div class="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/85 via-black/55 via-60% to-transparent px-3 pt-10 pb-2.5 max-md:px-2.5">
                <p class="text-body font-medium text-white"><RouterLink :to="plannedPage(p.video)" class="pointer-events-auto line-clamp-2 wrap-anywhere hover:underline">{{ p.video.title }}</RouterLink></p>
                <p class="tnum mt-0.5 text-cap font-medium text-warn">{{ note(p) }}</p>
                <p v-if="problems[p.id]" role="alert" class="mt-0.5 text-cap text-bad wrap-anywhere">{{ problems[p.id] }}</p>
                <div class="mt-1.5 flex items-center gap-3 text-cap text-fg-2">
                <span v-if="p.video.durationSec !== null" class="tnum">{{ duration(p.video.durationSec) }}</span>
                <p v-if="stateOf(p) === 'posting'" class="ml-auto flex h-8 items-center gap-2 max-md:h-[44px]" role="status"><span class="spinner" aria-hidden="true" /> Posting…</p>
                <button v-else-if="stateOf(p) === 'ready'" type="button" class="btn btn-secondary pointer-events-auto ml-auto h-8 text-small max-md:h-[44px]" :disabled="busy" aria-haspopup="dialog" :aria-label="`${problems[p.id] ? 'Try again' : 'Post now'}: ${p.video.title}`" @click="askPost(p)">{{ problems[p.id] ? "Try again" : "Post now" }}</button>
                </div>
              </div>
            </div>
          </article>
          <article v-else role="listitem" class="panel relative">
            <div class="relative min-h-[168px] w-full overflow-hidden rounded-[9px] bg-black" :style="{ aspectRatio: shapeOf(p) }">
              <img v-if="p.thumbnail" :src="p.thumbnail" alt="" loading="lazy" referrerpolicy="no-referrer" class="absolute inset-0 size-full object-cover" @load="onShape(p, $event)" />
              <span v-else class="absolute inset-x-0 top-1/4 flex flex-col items-center gap-1 text-cap text-fg-3"><Icon name="image" /> No picture</span>
              <!-- The picture opens the post too; the title is the button for keyboards and screen readers. -->
              <div class="absolute inset-0 cursor-pointer" aria-hidden="true" @click="opened = p" />
              <VideoPlayer
                v-if="p.kind !== 'photo'"
                cover
                :page-id="page!.id"
                :video-id="p.id"
                :label="postTitle(p)"
                :length-sec="p.durationSec"
                :about="about(p)"
                :playable="p.playable"
                :current="playingId === p.id"
                :load="playLink(p)"
                @start="playingId = p.id"
                @quiet="(on) => (quietId = on ? p.id : quietId === p.id ? null : quietId)"
              >
                <template #details="{ active }">
                  <p class="text-body font-medium"><button type="button" class="pointer-events-auto text-left wrap-anywhere hover:underline" :class="active ? 'line-clamp-1' : 'line-clamp-2'" aria-haspopup="dialog" @click="opened = p">{{ postTitle(p) }}</button></p>
                  <p v-if="!active" class="tnum mt-0.5 text-cap text-fg-2">{{ day(p.createdAt) }}<template v-if="!p.commentsOn"> · Comments off</template></p>
                </template>
                <template v-if="onlyThere(p)" #action>
                  <a :href="p.url!" target="_blank" rel="noopener noreferrer" class="pointer-events-auto ml-auto inline-flex h-8 items-center gap-1 text-cap font-medium hover:underline max-md:h-[44px]" :aria-label="`Watch ${postTitle(p)} on Instagram`">Watch<span class="max-md:hidden"> on Instagram</span> <Icon name="arrow-up-right" :size="12" /></a>
                </template>
              </VideoPlayer>
              <div v-else class="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/85 via-black/55 via-60% to-transparent px-3 pt-10 pb-2.5 max-md:px-2.5">
                <p class="text-body font-medium text-white"><button type="button" class="pointer-events-auto line-clamp-2 text-left wrap-anywhere hover:underline" aria-haspopup="dialog" @click="opened = p">{{ postTitle(p) }}</button></p>
                <p class="tnum mt-0.5 text-cap text-fg-2">{{ day(p.createdAt) }} · {{ kindOf(p) }}<template v-if="!p.commentsOn"> · Comments off</template></p>
              </div>
              <div class="pointer-events-none absolute inset-x-2 top-2 flex flex-wrap items-start gap-1.5 transition-opacity duration-200 motion-reduce:transition-none" :class="quietId === p.id && 'opacity-0'">
                <p v-if="counted(p).length" class="tnum flex h-8 items-center gap-2.5 rounded-md border border-line-strong bg-app/85 px-2 text-cap text-fg max-md:h-7 max-md:gap-2 max-md:px-1.5">
                  <span v-for="n in counted(p)" :key="n.key" class="pointer-events-auto inline-flex items-center gap-1" :class="n.key === 'comments' && 'max-md:hidden'" :title="`${n.value.toLocaleString()} ${n.many}`"><Icon :name="n.icon" :size="14" /> {{ num(n.value) }}<span class="sr-only"> {{ n.many }}</span></span>
                </p>
                <component :is="facebookTo(p)!.is" v-if="facebookTo(p)" v-bind="facebookTo(p)!" class="ml-auto grid size-8 place-items-center rounded-md border border-line-strong bg-app/85 hover:bg-hover max-md:size-[44px]" :class="quietId !== p.id && 'pointer-events-auto'" :aria-label="`${postTitle(p)}: also on Facebook. Open that post`" title="Also on Facebook"><FacebookIcon /></component>
              </div>
            </div>
          </article>
          </template>
        </div>
      </div>

      <EmptyState v-else-if="narrowed && (next || looking || moreFailed)" graphic="no-match" :title="searching ? 'No match so far' : `No ${kindName} so far`" :text="`${checked} checked.`">
        <button type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="looking" @click="searchOlder">{{ looking ? "Looking…" : moreFailed ? "Try again" : "Keep looking" }}</button>
      </EmptyState>
      <EmptyState v-else-if="searching" graphic="no-match" :title="`No ${kindName} match “${query.trim()}”`" text="Try another word, or clear the search.">
        <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="emit('clear')">Clear search</button>
      </EmptyState>
      <EmptyState v-else-if="typed && posts.length" graphic="no-match" :title="`No ${kindName} on this account`" />
      <EmptyState v-else graphic="images" title="No posts on this account yet" text="Reels you also post to Instagram will appear here." />

      <p v-if="moreFailed && shown.length" role="alert" class="mt-3 text-center text-small text-bad">{{ error }}</p>
      <div v-if="next && (shown.length || waiting.length) && !searching" class="mt-4 flex justify-center">
        <button type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="loading" @click="load(true)">{{ loading ? "Loading…" : moreFailed ? "Try again" : "Load more" }}</button>
      </div>

      <!-- Counts live here only -->
      <StatusBar v-if="account">
        <span class="flex min-w-0 items-center gap-2"><InstagramIcon /><span class="tnum truncate">{{ totals }}</span></span>
        <span v-if="gone" class="ml-auto flex min-w-0 items-center gap-1.5 text-ok" role="status"><Icon name="check" class="shrink-0" /><span class="truncate">{{ gone }}</span></span>
        <span v-else-if="narrowed && (shown.length || looking)" class="tnum ml-auto flex items-center gap-3" role="status">
          {{ looking ? `Looking through older posts · ${checked} checked` : `${searching ? matchCount : `${shown.length.toLocaleString()} ${kindName}`} in ${next ? `the newest ${checked}` : `all ${checked}`}` }}
          <button v-if="next && shown.length && !looking" type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="searchOlder">Look further</button>
        </span>
        <span v-else-if="posts.length && !narrowed" class="tnum ml-auto max-md:hidden">{{ next ? `Newest ${posts.length.toLocaleString()}` : `All ${posts.length.toLocaleString()}` }} shown</span>
      </StatusBar>
    </template>

    <InstagramPostDrawer
      v-if="page"
      :page-id="page.id"
      :post="opened"
      :account="account?.username ?? ''"
      :when="opened ? [day(opened.createdAt, true), opened.durationSec === null ? null : duration(opened.durationSec)].filter(Boolean).join(' · ') : ''"
      :settings-to="settingsTo"
      :facebook="opened ? facebookTo(opened) : null"
      :locked="!!asking"
      @close="opened = null"
      @changed="changed"
      @remove="askDelete"
    />
    <VideoDialog v-if="dialogFor && page" :key="dialogFor.id" :page-id="page.id" :video-id="dialogFor.id" :label="postTitle(dialogFor)" :length-sec="dialogFor.durationSec" :thumbnail="dialogFor.thumbnail" :load="playLink(dialogFor)" @close="dialogFor = null" />

    <Modal :open="postOpen" :title="postAsk ? `Post “${postAsk.video.title}” to Instagram now?` : ''" width="440px" :locked="busy" @close="postOpen = false">
      <template #default="{ titleId }">
        <div v-if="postAsk" class="p-5">
          <h2 :id="titleId" class="text-section font-semibold wrap-anywhere">Post “{{ postAsk.video.title }}” to Instagram now?</h2>
          <p class="mt-2 text-small text-fg-2">It goes up on @{{ account?.username }} right away<template v-if="!isSending(postAsk)"> instead of {{ whenShort(postAsk.publishAt) }}</template>.</p>
          <div class="mt-5 flex justify-end gap-2 max-md:[&>button]:min-h-[44px] max-md:[&>button]:flex-1">
            <button type="button" class="btn btn-secondary" data-autofocus :disabled="busy" @click="postOpen = false">Cancel</button>
            <button type="button" class="btn btn-primary" :disabled="busy" @click="postNow">Post now</button>
          </div>
        </div>
      </template>
    </Modal>

    <!-- The button names what goes. No extra checkbox. -->
    <Modal :open="!!asking" :title="goner ? `Delete this ${nameOf(goner)} from Instagram?` : ''" width="440px" :locked="deleting" @close="asking = null">
      <template #default="{ titleId }">
        <div v-if="goner" class="p-5">
          <h2 :id="titleId" class="text-section font-semibold">Delete this {{ nameOf(goner) }} from Instagram?</h2>
          <p class="mt-2 truncate text-small font-medium">{{ postTitle(goner) }}</p>
          <p class="mt-1 text-small text-fg-2">{{ leaves }}</p>
          <p v-if="deleteError" class="mt-3 text-small text-bad" role="alert">{{ deleteError }}</p>
          <div class="mt-5 flex justify-end gap-2 max-md:flex-col-reverse">
            <button type="button" class="btn btn-ghost max-md:min-h-[44px]" :disabled="deleting" @click="asking = null">Cancel</button>
            <!-- Dark words: white on this red is under 4.5:1. -->
            <button type="button" class="btn bg-bad font-medium text-app hover:brightness-110 max-md:min-h-[44px]" :disabled="deleting" @click="remove">{{ deleting ? "Deleting…" : "Delete from Instagram" }}</button>
          </div>
        </div>
      </template>
    </Modal>
  </div>
</template>
