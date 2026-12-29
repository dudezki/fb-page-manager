<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { api, artworkUrl } from "../../api";
import { blobBase64 } from "../../lib/cropImage";
import ArtworkDrawer, { type ArtworkHost } from "../ArtworkDrawer.vue";
import ThumbnailMaker from "../ThumbnailMaker.vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { duration, num, whenShort } from "../../format";
import { matches, wordsOf } from "../../lib/search";
import { loadStill, STILL_COUNT, stillPreview } from "../../lib/youtubeStills";
import { youtubeApi, type ChannelSummary, type ChannelVideo, type ChannelVideoDetails } from "../../lib/youtubeApi";
import { useAppStore } from "../../stores/app";
import EmptyState from "../EmptyState.vue";
import Icon, { type IconName } from "../Icon.vue";
import Modal from "../Modal.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import StatusBar from "../StatusBar.vue";
import YouTubeDialog from "../YouTubeDialog.vue";
import YouTubeVideoDrawer from "./YouTubeVideoDrawer.vue";
import YouTubeEmbed from "../YouTubeEmbed.vue";
import YouTubeIcon from "../YouTubeIcon.vue";
import VideosSkeleton from "../skeletons/VideosSkeleton.vue";

/**
 * Content › Published › YouTube (Figma 89 B): every video on the selected Page's channel, posted from here or not,
 * with YouTube's own numbers. Read from YouTube each time. Like the Facebook side it is a list or masonry cards (the
 * same choice, remembered on this device), filtered to regular videos or Shorts, and a video plays where it is: in
 * its card, or in a dialog from the list and on phones. Only what differs from a normal public video is marked.
 * Super admin only: the host shows this where the Page has a channel, and draws the chips and the search box.
 */
const props = defineProps<{ query: string; type: "all" | "videos" | "shorts" }>();
const emit = defineEmits<{ clear: [] }>();
const store = useAppStore();
const page = computed(() => store.selectedPage);

const videos = ref<ChannelVideo[]>([]);
/** The one video playing in its card, and the one open in the dialog. */
const playingId = ref<string | null>(null);
const dialogFor = ref<ChannelVideo | null>(null);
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
/**
 * When the list was last read. A thumbnail's address stays the same when its picture changes, and both YouTube's
 * servers and the browser keep the old picture under it for up to two hours; an address with this added is read anew.
 */
let readAt = Date.now();

async function load(more = false) {
  const id = page.value?.id;
  if (!id || (more && (loading.value || !next.value))) return;
  const mine = more ? run : ++run;
  if (!more) {
    fresh.value = true;
    readAt = Date.now();
    videos.value = [];
    next.value = null;
    playingId.value = null;
    dialogFor.value = null;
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

// ---- Type and search: what is loaded, then further back on request --------------------------------------
// YouTube's list can't be asked for one type or for words, so both narrow what is loaded.
const words = computed(() => wordsOf(props.query));
const searching = computed(() => words.value.length > 0);
const typed = computed(() => props.type !== "all");
/** Either narrows the list, so "nothing here" may only mean "not among the newest". */
const narrowed = computed(() => searching.value || typed.value);
const ofType = computed(() => (typed.value ? videos.value.filter((v) => v.short === (props.type === "shorts")) : videos.value));
const shown = computed(() => (searching.value ? ofType.value.filter((v) => matches(words.value, v.title)) : ofType.value));
const kindName = computed(() => (props.type === "shorts" ? "Shorts" : props.type === "videos" ? "regular videos" : "videos"));
/** A few pages per press, so one search can't use up the day's reads from YouTube. */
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

// ---- Layout: the same choice as the Facebook side, remembered on this device ----------------------------
type Layout = "list" | "cards";
const LAYOUTS: { v: Layout; l: string; icon: IconName }[] = [
  { v: "list", l: "List", icon: "list" },
  { v: "cards", l: "Cards", icon: "cards" },
];
const layout = ref<Layout>(localStorage.getItem("videosLayout") === "list" ? "list" : "cards");
watch(layout, (v) => localStorage.setItem("videosLayout", v));

// Masonry, by the Facebook side's rule: cards are dealt across columns in order, so the newest stay along the top
// and "Load more" adds to the bottom of each column. Phones always get two columns.
const CARD_MIN_WIDTH = 240;
const gridEl = ref<HTMLElement | null>(null);
const cols = ref(3);
const fitCols = (width: number) => (cols.value = Math.max(width >= 300 ? 2 : 1, Math.min(5, Math.floor(width / CARD_MIN_WIDTH))));
let gridObserver: ResizeObserver | undefined;
watch(
  gridEl,
  (el) => {
    gridObserver?.disconnect();
    if (!el) return;
    fitCols(el.clientWidth);
    gridObserver = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) fitCols(w);
    });
    gridObserver.observe(el);
  },
  { flush: "post" },
);
onBeforeUnmount(() => gridObserver?.disconnect());
const columns = computed(() => {
  const out: ChannelVideo[][] = Array.from({ length: cols.value }, () => []);
  shown.value.forEach((v, i) => out[i % cols.value]!.push(v));
  return out;
});

// ---- Playing: YouTube's own player, one at a time --------------------------------------------------------
/** YouTube's player only plays what others may watch here: not a private video, one still processing, or one whose owner turned embedding off. */
const canPlay = (v: ChannelVideo) => v.state === "ready" && v.embeddable && v.visibility !== "private";
/** A Short is upright; anything else takes its own shape, within what a card can hold. */
const shapeOf = (v: ChannelVideo) => (v.short ? Math.max(9 / 16, Math.min(1, v.aspect ?? 9 / 16)) : Math.max(1, Math.min(2.4, v.aspect ?? 16 / 9)));
const phone = matchMedia("(max-width: 767px)");
/** In its card where the card is big enough for YouTube's player; in the dialog from the list and on phones. */
function play(v: ChannelVideo) {
  if (layout.value === "cards" && !phone.matches) playingId.value = v.id;
  else dialogFor.value = v;
}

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
const isScheduled = (v: ChannelVideo) => !!v.publishAt && Date.parse(v.publishAt) > Date.now() && v.visibility === "private" && v.state !== "failed" && v.state !== "rejected";
// ---- Post now, as on the Facebook side (Figma 71): a video that waits for its time goes public at once ------
/** The video the question is about (kept while the dialog closes), the one being posted, and why each was refused. */
const asking = ref<ChannelVideo | null>(null);
const askOpen = ref(false);
const posting = ref<string | null>(null);
const refused = ref<Record<string, string>>({});
const postLabel = (v: ChannelVideo) => (posting.value === v.id ? "Posting…" : refused.value[v.id] ? "Try again" : "Post now");
function askPost(v: ChannelVideo) {
  asking.value = v;
  askOpen.value = true;
}
async function postNow() {
  const v = asking.value;
  if (!v || posting.value || !page.value) return;
  askOpen.value = false;
  posting.value = v.id;
  delete refused.value[v.id];
  try {
    await youtubeApi.publishNow(page.value.id, v.id);
    videos.value = videos.value.map((x) => (x.id === v.id ? { ...x, visibility: "public", publishAt: null, publishedAt: new Date().toISOString() } : x));
    say(v.id, "Posted on YouTube");
  } catch (e) {
    refused.value[v.id] = e instanceof Error ? e.message : String(e);
  } finally {
    posting.value = null;
  }
}
/** YouTube gives no number: likes hidden, comments off, or not live yet. */
const figure = (n: number | null) => (n === null ? "–" : num(n));
// ---- Thumbnails: an image, or a frame where the app can reach the video ----------------------------------
// YouTube gives no file to take a frame from. A video that is also on the Page uses Facebook's copy, the same
// video. Any other is read from the file the person picks on this computer: it stays in the browser, and only the
// finished picture is sent.
const local = ref<{ id: string; url: string } | null>(null);
const frameSrc = (v: ChannelVideo) => (local.value?.id === v.id ? local.value.url : page.value && v.facebook?.videoId ? api.videoFile(page.value.id, v.facebook.videoId) : null);
const videoInput = ref<HTMLInputElement | null>(null);
let videoFor: ChannelVideo | null = null;
/** Opens the frame maker: on the video where the app can read one, else on the stills YouTube made of it. */
async function takeFrame(v: ChannelVideo) {
  if (frameSrc(v)) return void make(v);
  if (making.value?.id !== v.id) {
    making.value = v;
    await nextTick();
  }
  maker.value?.openPicks();
}
/** YouTube's own stills of a video, for the maker. */
const stillsOf = (v: ChannelVideo) => Array.from({ length: STILL_COUNT }, (_, i) => ({ preview: stillPreview(v.id, i + 1), load: () => loadStill(v.id, i + 1) }));
/** From the stills to every frame: the video file on this computer. */
function chooseVideo() {
  videoFor = making.value;
  videoInput.value?.click();
}
async function videoChosen(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  const v = videoFor;
  if (!file || !v) return;
  if (local.value) URL.revokeObjectURL(local.value.url);
  local.value = { id: v.id, url: URL.createObjectURL(file) };
  await nextTick();
  void make(v);
}
const SHORT_NOTE = "YouTube may keep showing a frame of its own for a Short. After using one, open the Short to check.";
const making = ref<ChannelVideo | null>(null);
const makerOpen = ref(false);
const maker = ref<InstanceType<typeof ThumbnailMaker> | null>(null);
const makerSaving = ref(false);
const makerError = ref<string | null>(null);
watch(makerOpen, () => (makerError.value = null));
const imageInput = ref<HTMLInputElement | null>(null);
let imageFor: ChannelVideo | null = null;
/** The pictures just sent, by video: YouTube's own address keeps the old one for a while. */
const sent = ref<Record<string, string>>({});
/** The row that just changed and what to say on it, for a few seconds. */
const done = ref<{ id: string; text: string } | null>(null);
let doneTimer: number | undefined;
// A video that is only on YouTube can become a post on the Page. YouTube gives apps no file, so the upload page asks
// for it; what is known here (title, shape, picture) travels along in the history entry.
const toFacebook = (v: ChannelVideo) => ({
  name: "new-batch",
  query: { youtube: v.id },
  state: { youtube: { id: v.id, pageId: page.value?.id ?? null, title: v.title, short: v.short, durationSec: v.durationSec, thumbnail: thumb(v, true) } },
});
function thumb(v: ChannelVideo, large = false) {
  if (sent.value[v.id]) return sent.value[v.id]!;
  const src = large ? (v.thumbnailLarge ?? v.thumbnail) : v.thumbnail;
  return src?.startsWith("https://i.ytimg.com/") ? `${src}${src.includes("?") ? "&" : "?"}t=${readAt}` : src;
}
async function make(v: ChannelVideo, image?: File) {
  if (making.value?.id !== v.id) {
    making.value = v;
    await nextTick();
  }
  if (image) await maker.value?.openImage(image);
  else maker.value?.openFrame();
}
function say(id: string, text: string) {
  done.value = { id, text };
  clearTimeout(doneTimer);
  doneTimer = window.setTimeout(() => (done.value = null), 6000);
}

// Changing or deleting a video (Figma 89 C). The list is corrected from what YouTube answered, not read again.
const editing = ref<ChannelVideo | null>(null);
/** Said in the status bar: the deleted video's row is gone. */
const gone = ref<string | null>(null);
let goneTimer: number | undefined;
/** For the drawer's search check: a title another video already has costs points. */
const otherTitles = computed(() => videos.value.filter((v) => v.id !== editing.value?.id).map((v) => v.title));
function videoChanged(id: string, now: ChannelVideoDetails) {
  videos.value = videos.value.map((v) => (v.id === id ? { ...v, title: now.title, visibility: now.visibility, publishAt: now.publishAt } : v));
  say(id, "Changed on YouTube");
}
function videoDeleted(id: string) {
  const had = videos.value.find((v) => v.id === id);
  videos.value = videos.value.filter((v) => v.id !== id);
  if (channel.value) channel.value = { ...channel.value, videos: Math.max(0, channel.value.videos - 1) };
  gone.value = had?.facebook ? "Deleted from YouTube · the Facebook post is unchanged" : "Deleted from YouTube";
  clearTimeout(goneTimer);
  goneTimer = window.setTimeout(() => (gone.value = null), 8000);
}
function changeThumbnail(v: ChannelVideo) {
  editing.value = null;
  chooseImage(v);
}
function chooseImage(v: ChannelVideo) {
  imageFor = v;
  imageInput.value?.click();
}
function imageChosen(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file && imageFor) void make(imageFor, file);
}
function said(v: ChannelVideo, picture: Blob) {
  if (sent.value[v.id]) URL.revokeObjectURL(sent.value[v.id]!);
  sent.value = { ...sent.value, [v.id]: URL.createObjectURL(picture) };
  say(v.id, "Thumbnail updated on YouTube");
}
// ---- AI artwork: the drawer the Facebook side uses, with drafts kept for the YouTube video ---------------
const artFor = ref<{ video: ChannelVideo; pageId: string } | null>(null);
const artOpen = ref(false);
async function openArt(v: ChannelVideo) {
  if (!page.value) return;
  artFor.value = { video: v, pageId: page.value.id };
  await nextTick(); // the drawer has to be there, closed, to slide in
  artOpen.value = true;
}
const artKind = (v: ChannelVideo) => (v.short ? "reel" : "video");
const artHost = computed<ArtworkHost>(() => {
  const { video, pageId } = artFor.value!;
  return {
    list: () => youtubeApi.videoArtwork(pageId, video.id),
    generate: (body, signal) => youtubeApi.generateVideoArtwork(pageId, video.id, artKind(video), body, signal),
    remove: api.deleteArtwork,
    src: artworkUrl,
    use: async (a, jpeg) => {
      await youtubeApi.useVideoArtwork(pageId, video.id, a.id, jpeg);
      said(video, await (await fetch(`data:image/jpeg;base64,${jpeg}`)).blob());
    },
  };
});
/** The video a thumbnail drawer is open for; its row keeps its tools showing. */
const drawerId = computed(() => (editing.value ? editing.value.id : artOpen.value ? artFor.value?.video.id : makerOpen.value ? making.value?.id : null));
async function saveMade(jpeg: Blob) {
  const v = making.value;
  if (!v || !page.value) return;
  makerSaving.value = true;
  makerError.value = null;
  try {
    await youtubeApi.videoThumbnail(page.value.id, v.id, await blobBase64(jpeg));
    makerOpen.value = false;
    said(v, jpeg);
  } catch (e) {
    makerError.value = e instanceof Error ? e.message : String(e);
  } finally {
    makerSaving.value = false;
  }
}
onBeforeUnmount(() => {
  clearTimeout(doneTimer);
  clearTimeout(goneTimer);
  Object.values(sent.value).forEach((u) => URL.revokeObjectURL(u));
  if (local.value) URL.revokeObjectURL(local.value.url);
});

const NUMBERS = [
  { key: "views", label: "Views", icon: "eye" },
  { key: "likes", label: "Likes", icon: "heart" },
  { key: "comments", label: "Comments", icon: "comment" },
] as const;
const facebookTo = (v: ChannelVideo) =>
  v.facebook?.batchId
    ? { is: "RouterLink", to: { name: "batch", params: { id: v.facebook.batchId } } }
    : v.facebook?.videoId
      ? { is: "a", href: `https://www.facebook.com/${encodeURIComponent(v.facebook.videoId)}`, target: "_blank", rel: "noopener noreferrer" }
      : null;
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
    <!-- The host's filter row keeps a place for this at its right end. -->
    <Teleport defer to="#content-tools">
      <div role="group" aria-label="Layout" class="flex rounded-md border border-line-strong p-0.5">
        <button
          v-for="o in LAYOUTS"
          :key="o.v"
          type="button"
          class="grid h-7 w-8 place-items-center rounded-sm transition-colors"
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

    <VideosSkeleton v-if="skeleton && layout === 'cards'" layout="cards" :reels="type === 'shorts'" label="Loading the channel’s videos" />
    <SkeletonRegion v-else-if="skeleton" label="Loading the channel’s videos">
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
      <template v-if="shown.length && layout === 'list'">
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
            <!-- A Short stands upright: YouTube's picture of it is wide with blurred sides, so only its middle is shown. -->
            <span class="relative block overflow-hidden bg-raised md:rounded-md" :class="v.short ? 'max-md:aspect-[4/5] md:mx-auto md:h-[80px] md:w-[45px]' : 'max-md:aspect-video md:h-[50px] md:w-[88px]'">
              <img v-if="thumb(v)" :src="thumb(v)!" alt="" loading="lazy" referrerpolicy="no-referrer" class="size-full object-cover" />
              <span v-else class="grid size-full place-items-center text-fg-3"><Icon name="image" /></span>
              <button
                v-if="canPlay(v)"
                type="button"
                class="absolute inset-0 z-10 grid place-items-center bg-black/0 text-white transition-colors hover:bg-black/35 focus-visible:bg-black/35"
                aria-haspopup="dialog"
                :aria-label="`Play ${v.title}`"
                @click="play(v)"
              >
                <span class="grid size-8 place-items-center rounded-full bg-black/60 max-md:size-[44px]"><Icon name="play" :size="14" /></span>
              </button>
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
                <template v-if="v.short && type === 'all'">Short · </template>{{ length(v.durationSec) }}<span v-if="v.publishedAt && !isScheduled(v)" class="xl:hidden"> · {{ day(v.publishedAt) }}</span>
              </p>
              <p v-if="numbersLine(v)" class="tnum mt-1 text-small text-fg-3 md:hidden">{{ numbersLine(v) }}</p>
              <p v-if="mark(v)" class="mt-1 truncate text-cap max-md:text-small max-md:whitespace-normal xl:hidden" :class="mark(v)!.tone">{{ mark(v)!.text }}</p>
              <p v-if="done?.id === v.id" class="mt-1 text-cap text-ok" role="status">{{ done.text }}</p>
              <p v-if="refused[v.id]" class="mt-1 text-cap text-bad" role="alert">{{ refused[v.id] }}</p>
              <div class="relative z-10 mt-2 flex flex-wrap gap-1.5 md:hidden">
                <button v-if="isScheduled(v)" type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" :disabled="!!posting" aria-haspopup="dialog" :aria-label="`${refused[v.id] ? 'Try again' : 'Post now'}: ${v.title}`" @click="askPost(v)"><span v-if="posting === v.id" class="spinner" aria-hidden="true" />{{ postLabel(v) }}</button>
                <button type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" aria-haspopup="dialog" :aria-label="`Edit ${v.title} on YouTube`" @click="editing = v"><Icon name="edit" /> Edit</button>
                <button type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" aria-haspopup="dialog" :aria-label="`Generate artwork for ${v.title}`" @click="openArt(v)"><Icon name="sparkles" /> Generate</button>
                <button type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" aria-haspopup="dialog" :aria-label="`Upload a thumbnail for ${v.title}`" @click="chooseImage(v)"><Icon name="upload" /> Upload</button>
                <button type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" aria-haspopup="dialog" :aria-label="`Take a frame as the thumbnail for ${v.title}`" @click="takeFrame(v)"><Icon name="film" /> Take a frame</button>
                <RouterLink v-if="!v.facebook" :to="toFacebook(v)" class="btn btn-secondary h-8 text-small max-md:h-[44px]" :aria-label="`Post ${v.title} to Facebook`"><Icon name="send" /> Post to Facebook</RouterLink>
              </div>
            </div>
            <span class="truncate text-cap max-xl:hidden" :class="mark(v)?.tone">{{ mark(v)?.text }}</span>
            <span class="tnum text-small text-fg max-xl:hidden">{{ isScheduled(v) ? "–" : day(v.publishedAt) }}</span>
            <!-- Not out yet, so no numbers: the Facebook link moves there and leaves the row's end to Post now. -->
            <template v-if="!isScheduled(v)">
            <span class="tnum text-right text-small max-md:hidden" :class="v.views === null ? 'text-fg-3' : 'text-fg'">{{ figure(v.views) }}</span>
            <span class="tnum text-right text-small max-lg:hidden" :class="v.likes === null ? 'text-fg-3' : 'text-fg'">{{ figure(v.likes) }}</span>
            <span class="tnum text-right text-small max-lg:hidden" :class="v.comments === null ? 'text-fg-3' : 'text-fg'">{{ figure(v.comments) }}</span>
            </template>
            <span class="flex justify-end max-md:absolute max-md:top-2 max-md:right-2" :class="isScheduled(v) && 'lg:col-span-3'">
              <component
                :is="facebookTo(v)!.is"
                v-if="facebookTo(v)"
                v-bind="facebookTo(v)!"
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
            <!-- With a mouse the tools lie over the row's right edge and wait for hover or keyboard focus. Touch screens of that width keep them visible. -->
            <div
              class="absolute inset-y-0 right-0 z-10 flex items-center gap-1.5 pr-2 max-md:hidden"
              :class="[
                isScheduled(v)
                  ? 'hoverable:not-group-hover:not-group-focus-within:[&>:not([data-post-now])]:hidden group-hover:bg-surface group-focus-within:bg-surface'
                  : 'bg-[linear-gradient(to_right,transparent,var(--color-surface)_2.5rem)] pl-14 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 hoverable:opacity-0',
                drawerId === v.id && 'opacity-100!',
              ]"
            >
              <button type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" aria-haspopup="dialog" :aria-label="`Edit ${v.title} on YouTube`" @click="editing = v"><Icon name="edit" /> Edit</button>
                <button type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" aria-haspopup="dialog" :aria-label="`Generate artwork for ${v.title}`" @click="openArt(v)"><Icon name="sparkles" /> Generate</button>
                <button type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" aria-haspopup="dialog" :aria-label="`Upload a thumbnail for ${v.title}`" @click="chooseImage(v)"><Icon name="upload" /> Upload</button>
                <button type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" aria-haspopup="dialog" :aria-label="`Take a frame as the thumbnail for ${v.title}`" @click="takeFrame(v)"><Icon name="film" /> Take a frame</button>
                <RouterLink v-if="!v.facebook" :to="toFacebook(v)" class="btn btn-secondary h-8 text-small max-md:h-[44px]" :aria-label="`Post ${v.title} to Facebook`"><Icon name="send" /> Post to Facebook</RouterLink>
              <button data-post-now v-if="isScheduled(v)" type="button" class="btn btn-secondary h-8 text-small max-md:h-[44px]" :disabled="!!posting" aria-haspopup="dialog" :aria-label="`${refused[v.id] ? 'Try again' : 'Post now'}: ${v.title}`" @click="askPost(v)"><span v-if="posting === v.id" class="spinner" aria-hidden="true" />{{ postLabel(v) }}</button>
            </div>
          </li>
        </ul>
      </template>

      <!-- Masonry cards, as on the Facebook side (Figma 74): the picture is the card and its details lie over its foot. -->
      <div v-else-if="shown.length" ref="gridEl" role="list" class="fade-in flex items-start gap-4 max-md:gap-2.5">
        <div v-for="(col, ci) in columns" :key="ci" role="presentation" class="flex min-w-0 flex-1 flex-col gap-4 max-md:gap-2.5">
          <article v-for="v in col" :key="v.id" role="listitem" class="panel relative">
            <!-- Playing: YouTube's player takes the card, and a strip under it holds what the app adds, clear of YouTube's own controls. -->
            <div v-if="playingId === v.id" class="overflow-hidden rounded-[9px] bg-black">
              <div class="relative min-h-[200px] w-full" :style="{ aspectRatio: shapeOf(v) }">
                <YouTubeEmbed :video-id="v.id" :label="v.title" />
              </div>
              <div class="flex h-9 items-center gap-1 bg-raised pr-1 pl-3">
                <p class="min-w-0 flex-1 truncate text-cap font-medium">{{ v.title }}</p>
                <button type="button" class="grid size-7 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg" aria-haspopup="dialog" :aria-label="`Play ${v.title} larger`" title="Play larger" @click="((playingId = null), (dialogFor = v))">
                  <Icon name="maximize" />
                </button>
                <button type="button" class="grid size-7 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg" :aria-label="`Stop ${v.title}`" title="Stop" @click="playingId = null">
                  <Icon name="x" />
                </button>
              </div>
            </div>
            <div v-else class="relative w-full overflow-hidden rounded-[9px] bg-black" :class="refused[v.id] ? 'min-h-72' : 'min-h-[168px]'" :style="{ aspectRatio: shapeOf(v) }">
              <template v-if="true">
                <img v-if="thumb(v, true)" :src="thumb(v, true)!" alt="" loading="lazy" referrerpolicy="no-referrer" class="absolute inset-0 size-full object-cover" />
                <span v-else class="absolute inset-x-0 top-1/4 flex flex-col items-center gap-1 text-cap text-fg-3"><Icon name="image" /> No thumbnail</span>
                <div class="absolute top-2 right-2 z-10 flex gap-1.5">
                  <button type="button" class="grid size-8 place-items-center rounded-md border border-line-strong bg-app/85 text-fg hover:bg-hover max-md:size-[44px]" aria-haspopup="dialog" :aria-label="`Edit ${v.title} on YouTube`" title="Edit on YouTube" @click="editing = v"><Icon name="edit" /></button>
                  <button type="button" class="grid size-8 place-items-center rounded-md border border-line-strong bg-app/85 text-fg hover:bg-hover max-md:size-[44px]" aria-haspopup="dialog" :aria-label="`Generate artwork for ${v.title}`" title="Generate artwork" @click="openArt(v)"><Icon name="sparkles" /></button>
                  <button type="button" class="grid size-8 place-items-center rounded-md border border-line-strong bg-app/85 text-fg hover:bg-hover max-md:size-[44px]" aria-haspopup="dialog" :aria-label="`Upload a thumbnail for ${v.title}`" title="Upload a thumbnail" @click="chooseImage(v)"><Icon name="upload" /></button>
                  <button type="button" class="grid size-8 place-items-center rounded-md border border-line-strong bg-app/85 text-fg hover:bg-hover max-md:hidden" aria-haspopup="dialog" :aria-label="`Take a frame as the thumbnail for ${v.title}`" title="Take a frame" @click="takeFrame(v)"><Icon name="film" /></button>
                </div>
                <RouterLink
                  v-if="!v.facebook"
                  :to="toFacebook(v)"
                  class="absolute top-2 left-2 z-10 inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-app/85 px-2 text-cap text-fg hover:bg-hover max-md:size-[44px] max-md:justify-center max-md:px-0"
                  :aria-label="`Post ${v.title} to Facebook`"
                  ><Icon name="send" :size="14" /><span class="max-md:sr-only">Post to Facebook</span></RouterLink
                >
                <component
                  :is="facebookTo(v)!.is"
                  v-if="facebookTo(v)"
                  v-bind="facebookTo(v)!"
                  class="absolute top-2 left-2 z-10 inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-app/85 px-2 text-cap text-fg hover:bg-hover max-md:h-7 max-md:px-1.5"
                  :aria-label="`${v.title}: also on Facebook. Open that post`"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" class="shrink-0">
                    <circle cx="8" cy="8" r="8" fill="#1877F2" />
                    <path d="M10.9 10.3l.35-2.3H9.05V6.5c0-.63.3-1.25 1.3-1.25h1V3.3s-.9-.16-1.77-.16c-1.8 0-2.98 1.1-2.98 3.07V8H4.6v2.3h2V16h2.45v-5.7z" fill="#fff" />
                  </svg>
                  <span class="max-md:sr-only">Facebook</span>
                </component>
                <div class="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/85 via-black/55 via-60% to-transparent px-3 pt-10 pb-2.5 max-md:px-2.5">
                  <p class="text-body font-medium text-white [overflow-wrap:anywhere]" :class="v.short ? 'line-clamp-2' : 'line-clamp-1'">
                    <a :href="v.url" target="_blank" rel="noopener noreferrer" class="hover:underline" :aria-label="`${v.title}. Open on YouTube`">{{ v.title }}</a>
                  </p>
                  <p class="tnum mt-0.5 truncate text-cap text-fg-2">
                    <span v-if="mark(v)" class="font-medium" :class="mark(v)!.tone === 'text-fg-3' ? 'text-fg-2' : mark(v)!.tone">{{ mark(v)!.text }}</span
                    ><template v-if="v.short && type === 'all'"><template v-if="mark(v)"> · </template>Short</template
                    ><template v-if="v.publishedAt && !isScheduled(v)"><template v-if="mark(v) || (v.short && type === 'all')"> · </template>{{ day(v.publishedAt) }}</template>
                  </p>
                  <p v-if="done?.id === v.id" class="mt-0.5 text-cap text-ok" role="status">{{ done.text }}</p>
                  <p v-if="refused[v.id]" class="mt-0.5 text-cap text-bad [overflow-wrap:anywhere]" role="alert">{{ refused[v.id] }}</p>
                  <div class="mt-1.5 flex items-center gap-3">
                    <button
                      v-if="canPlay(v)"
                      type="button"
                      class="tnum inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-white/15 pr-3 pl-2.5 text-cap font-medium text-white backdrop-blur-sm hover:bg-white/25 max-md:h-[44px] max-md:px-3.5"
                      :aria-haspopup="phone.matches ? 'dialog' : undefined"
                      :aria-label="`Play ${v.title}`"
                      @click="play(v)"
                    >
                      <Icon name="play" :size="14" /> {{ length(v.durationSec) }}
                    </button>
                    <span v-else class="tnum text-cap text-fg-2">{{ length(v.durationSec) }}</span>
                    <button v-if="isScheduled(v)" type="button" class="btn btn-secondary ml-auto h-8 text-small max-md:h-[44px]" :disabled="!!posting" aria-haspopup="dialog" :aria-label="`${refused[v.id] ? 'Try again' : 'Post now'}: ${v.title}`" @click="askPost(v)"><span v-if="posting === v.id" class="spinner" aria-hidden="true" />{{ postLabel(v) }}</button>
                    <span v-else class="tnum ml-auto flex min-w-0 items-center gap-2.5 text-cap text-fg-2">
                      <template v-for="n in NUMBERS" :key="n.key">
                        <span v-if="v[n.key] !== null" class="inline-flex items-center gap-1" :class="n.key !== 'views' && 'max-md:hidden'" :title="`${v[n.key]!.toLocaleString()} ${n.label.toLowerCase()}`">
                          <Icon :name="n.icon" :size="14" class="text-fg-3" />{{ num(v[n.key]) }}<span class="sr-only"> {{ n.label.toLowerCase() }}</span>
                        </span>
                      </template>
                    </span>
                  </div>
                </div>
              </template>
            </div>
          </article>
        </div>
      </div>

      <EmptyState v-else-if="narrowed && (next || looking || moreFailed)" graphic="no-match" :title="searching ? 'No match so far' : `No ${kindName} so far`" :text="`${checked} checked.`">
        <button type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="looking" @click="searchOlder">{{ looking ? "Looking…" : moreFailed ? "Try again" : "Keep looking" }}</button>
      </EmptyState>
      <EmptyState v-else-if="searching" graphic="no-match" :title="`No ${kindName} match “${query.trim()}”`" :text="`All ${checked} on this channel were checked.`">
        <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="emit('clear')">Clear search</button>
      </EmptyState>
      <EmptyState v-else-if="typed" graphic="no-match" :title="`No ${kindName} on this channel`" />
      <EmptyState v-else graphic="movies" title="No videos on this channel yet" text="Videos you also post to YouTube will appear here." />

      <p v-if="moreFailed && shown.length" role="alert" class="mt-3 text-center text-small text-bad">{{ error }}</p>
      <div v-if="next && shown.length && !searching" class="mt-4 flex justify-center">
        <button type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="loading" @click="load(true)">{{ loading ? "Loading…" : moreFailed ? "Try again" : "Load more" }}</button>
      </div>

      <!-- Counts live here only -->
      <StatusBar v-if="channel">
        <span class="flex min-w-0 items-center gap-2"><YouTubeIcon /><span class="tnum truncate">{{ totals }}</span></span>
        <span v-if="gone" class="ml-auto flex min-w-0 items-center gap-1.5 text-ok" role="status"><Icon name="check" class="shrink-0" /><span class="truncate">{{ gone }}</span></span>
        <span v-else-if="narrowed && (shown.length || looking)" class="tnum ml-auto flex items-center gap-3" role="status">
          {{ looking ? `Looking through older videos · ${checked} checked` : `${searching ? matchCount : `${shown.length.toLocaleString()} ${kindName}`} in ${next ? `the newest ${checked}` : `all ${checked}`}` }}
          <button v-if="next && shown.length && !looking" type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="searchOlder">Look further</button>
        </span>
        <span v-else-if="videos.length && !narrowed" class="tnum ml-auto max-md:hidden">{{ next ? `Newest ${videos.length.toLocaleString()}` : `All ${videos.length.toLocaleString()}` }} shown</span>
      </StatusBar>
    </template>
    <input ref="videoInput" type="file" accept="video/*" class="hidden" @change="videoChosen" />
    <input ref="imageInput" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" @change="imageChosen" />
    <ThumbnailMaker
      v-if="making && page"
      ref="maker"
      :key="making.id"
      v-model:open="makerOpen"
      :video-src="frameSrc(making)"
      :picks="frameSrc(making) ? undefined : stillsOf(making)"
      picks-name="YouTube's still"
      :other="frameSrc(making) ? undefined : 'Use the video file'"
      @other="chooseVideo"
      :video-size="making.short ? { width: 720, height: 1280 } : { width: 1280, height: 720 }"
      :format="making.short ? 'reel' : 'video'"
      :title="making.title.length <= 48 ? making.title : ''"
      :page="page"
      :subtitle="making.title"
      :note="making.short ? SHORT_NOTE : undefined"
      :saving="makerSaving"
      :error="makerError"
      use-label="Use on YouTube"
      saving-label="Sending to YouTube…"
      @use="saveMade"
    />
    <ArtworkDrawer
      v-if="artFor"
      :key="artFor.video.id"
      :open="artOpen"
      :subtitle="artFor.video.title"
      :page-id="artFor.pageId"
      :kind="artKind(artFor.video)"
      :host="artHost"
      :cover="thumb(artFor.video, true)"
      :video-src="frameSrc(artFor.video)"
      use-label="Use on YouTube"
      using-label="Sending to YouTube…"
      @close="artOpen = false"
    >
      <template v-if="artFor.video.short" #intro><p class="mb-3 text-cap text-fg-3">{{ SHORT_NOTE }}</p></template>
    </ArtworkDrawer>
    <YouTubeVideoDrawer
      v-if="page"
      :page-id="page.id"
      :video="editing"
      :channel="channel?.title ?? 'the channel'"
      :when="editing ? [day(editing.publishedAt), length(editing.durationSec)].filter(Boolean).join(' · ') : ''"
      :thumbnail="editing ? thumb(editing, false) : null"
      :settings-to="settingsTo"
      :facebook="editing ? (facebookTo(editing) ?? null) : null"
      :other-titles="otherTitles"
      @close="editing = null"
      @changed="videoChanged"
      @deleted="videoDeleted"
      @thumbnail="changeThumbnail"
    />
    <Modal :open="askOpen" :title="asking ? `Post “${asking.title}” to YouTube now?` : ''" width="440px" @close="askOpen = false">
      <template #default="{ titleId }">
        <div v-if="asking" class="p-5">
          <h2 :id="titleId" class="text-section font-semibold wrap-anywhere">Post “{{ asking.title }}” to YouTube now?</h2>
          <p class="mt-2 text-small text-fg-2">It goes public on {{ channel?.title ?? "the channel" }} right away<template v-if="asking.publishAt"> instead of {{ whenShort(asking.publishAt) }}</template>.</p>
          <div class="mt-5 flex justify-end gap-2 max-md:[&>button]:h-11 max-md:[&>button]:flex-1">
            <button type="button" class="btn btn-secondary" data-autofocus @click="askOpen = false">Cancel</button>
            <button type="button" class="btn btn-primary" @click="postNow">Post now</button>
          </div>
        </div>
      </template>
    </Modal>
    <YouTubeDialog v-if="dialogFor" :key="dialogFor.id" :video-id="dialogFor.id" :label="dialogFor.title" :aspect="shapeOf(dialogFor)" :url="dialogFor.url" @close="dialogFor = null" />
  </div>
</template>
