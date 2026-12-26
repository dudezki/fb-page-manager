<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { aiImageUrl, api, artworkUrl, type Artwork, type Frame, type PageVideo, type PhotoPostListItem, type ScheduledVideo, type ThumbnailChange, type ThumbnailResults, type VideoKind, type VideoStats } from "../../api";
import ArtDirectionFields from "../ArtDirectionFields.vue";
import Drawer from "../Drawer.vue";
import GeneratingTiles from "../GeneratingTiles.vue";
import DraftHoverCard from "../DraftHoverCard.vue";
import { useDraftHover } from "../../lib/draftHover";
import { useStopGeneration } from "../../lib/stopGeneration";
import ModelPicker from "../ModelPicker.vue";
import StarRating from "../StarRating.vue";
import { formatCost, modelById, useImageModelChoice } from "../../lib/imageModels";
import Icon, { type IconName } from "../Icon.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import ThumbnailMaker from "../ThumbnailMaker.vue";
import Modal from "../Modal.vue";
import PostToYouTubeDrawer from "../PostToYouTubeDrawer.vue";
import VideoDialog from "../VideoDialog.vue";
import VideoPlayer from "../VideoPlayer.vue";
import ThumbnailMark from "./ThumbnailMark.vue";
import YouTubeMark from "./YouTubeMark.vue";
import ThumbnailResultDrawer from "./ThumbnailResultDrawer.vue";
import { bestKind, hasMark } from "../../lib/thumbnailResults";
import VideosSkeleton from "../skeletons/VideosSkeleton.vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { duration } from "../../format";
import { blobBase64, canvasJpegBase64, drawCropped, loadImage, type Aspect } from "../../lib/cropImage";
import { useAppStore } from "../../stores/app";
import EmptyState from "../EmptyState.vue";
import NoPage from "../NoPage.vue";
import StatusBar from "../StatusBar.vue";
import MatchLine from "./MatchLine.vue";
import { useOlderVideos } from "../../composables/useOlderVideos";
import { isAway } from "../../lib/attention";
import { youtubeApi, type CopyMark } from "../../lib/youtubeApi";
import { useYouTubeStore } from "../../stores/youtube";
import { usePlayerStore } from "../../stores/player";
import { matches, postText, wordsOf } from "../../lib/search";

/**
 * The Published tab of Content: every video and Reel on the selected Page, read live from Facebook (old ones
 * included), and under "All" the photo posts made here as well. Each video shows its thumbnail and can take a new
 * one: a frame of the video or an uploaded image, with words (the thumbnail maker, Figma 66), or AI artwork.
 * Nothing changes on Facebook until "Use" is pressed. The host draws the heading, the tabs and the type chips.
 */
const props = defineProps<{
  type: "all" | "videos" | "reels";
  /** The selected Page's photo posts made in this app, loaded by the host. Only "all" lists them. */
  posts: PhotoPostListItem[];
  postsLoaded: boolean;
  /** What the host's search box says. */
  query: string;
}>();
const store = useAppStore();
const page = computed(() => store.selectedPage);

/** The kinds Facebook is asked for. Under "all" a video's own `kind` says what it is. */
const kinds = computed<VideoKind[]>(() => (props.type === "all" ? ["video", "reel"] : [props.type === "reels" ? "reel" : "video"]));
const all = computed(() => props.type === "all");
const videos = ref<PageVideo[]>([]);
/** Where each kind's next page starts; a kind with no entry has nothing more. */
const next = ref<Partial<Record<VideoKind, string>>>({});
/** The oldest video each kind's list has reached. Kept per list, not per video: the Videos list has Reels in it too. */
const oldest = ref<Partial<Record<VideoKind, number>>>({});
const hasMore = computed(() => kinds.value.some((k) => next.value[k]));
/** Counts up whenever the Page or the type changes, so a late answer for the previous list is dropped. */
let listRun = 0;
const loading = ref(false);
/** A fresh list (new Page or Videos/Reels switch), not "Load more": the only case that shows the skeleton. */
const freshLoading = ref(false);
const skeleton = useSkeleton(freshLoading);
const error = ref<string | null>(null);
/** The error is about the next page of the list, so it is told at the bottom, where the person is. */
const moreFailed = ref(false);
// ---- Pinned videos (Figma 78): first in Videos and in Reels, each with its own pins. "All" only marks them ------
const saved = ref<{ videoId: string; kind: VideoKind }[]>([]);
/** Being unpinned: out of sight, but kept in place until that is saved, so a failure changes no order. */
const leaving = ref(new Set<string>());
const pins = computed(() => saved.value.filter((p) => !leaving.value.has(p.videoId)));
/** The pinned videos themselves: one may be older than the pages of the list loaded so far. */
const pinnedVideos = ref<PageVideo[]>([]);
const pinnedIds = computed(() => new Set(pins.value.map((p) => p.videoId)));
const pinning = new Set<string>();
const pinFailed = ref<Record<string, string>>({});
/** Moves the card at once and puts it back if the app can't save it. */
async function togglePin(v: PageVideo) {
  const pageId = page.value?.id;
  if (!pageId || pinning.has(v.id)) return;
  const mine = listRun;
  const was = pinnedIds.value.has(v.id);
  const kind = all.value ? v.kind : kinds.value[0]!;
  const drop = () => (saved.value = saved.value.filter((p) => p.videoId !== v.id));
  pinning.add(v.id);
  delete pinFailed.value[v.id];
  // Kept from the list, so it still has something to show when the list is loaded without it.
  if (!was && !pinnedVideos.value.some((x) => x.id === v.id)) pinnedVideos.value = [...pinnedVideos.value, v];
  if (!all.value) playingId.value = null; // the cards are dealt again, which would cut a playing video off
  if (was) leaving.value.add(v.id);
  else saved.value = [{ videoId: v.id, kind }, ...saved.value];
  void followCard(v.id);
  try {
    if (was) await api.unpinVideo(pageId, v.id, all.value ? undefined : kind);
    else await api.pinVideo(pageId, v.id, kind);
    if (mine !== listRun) return;
    if (was) drop();
    announce.value = was ? `${label(v)} is unpinned` : `${label(v)} is pinned to the top`;
  } catch {
    if (mine !== listRun) return;
    if (was) leaving.value.delete(v.id);
    else drop();
    pinFailed.value[v.id] = was ? "Couldn’t unpin it. Try again." : "Couldn’t pin it. Try again.";
    void followCard(v.id);
  } finally {
    pinning.delete(v.id);
    if (mine === listRun) leaving.value.delete(v.id);
  }
}
/** Keeps the keyboard, and the view, on a card that moved. An old one may have left the list: then the first card. */
async function followCard(id: string) {
  await nextTick();
  // A list row holds two: its first button, and on phones the options button in its place. Only one is shown.
  const shown = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].find((el) => el.offsetParent !== null);
  (shown(`[data-video-focus="${CSS.escape(id)}"]`) ?? shown("[data-video-focus]"))?.focus();
}

// ---- Search (Figma 79): what is loaded, then older videos from Facebook. Its watchers are at the end, after the list ------------------------------------------
const words = computed(() => wordsOf(props.query));
const older = useOlderVideos({
  pageId: () => page.value?.id,
  kinds: () => kinds.value,
  query: () => props.query,
  ready: () => !freshLoading.value && (!all.value || props.postsLoaded),
  start: () => next.value,
  matched: () => items.value.length > 0,
  known: (id) => [...videos.value, ...pinnedVideos.value, ...scheduled.value].some((v) => v.id === id),
  onFound: (list, k) => {
    for (let i = 0; i < list.length; i += 50) void loadStats(list.slice(i, i + 50), k);
  },
});
const { on: searching, looking, more: hasOlder, failed: searchFailed, stopped: searchStopped } = older;
/** The loaded videos, and while searching the older ones it found. */
const pool = computed(() => {
  if (!searching.value || !older.found.value.length) return videos.value;
  const have = new Set(videos.value.map((v) => v.id));
  return [...videos.value, ...older.found.value.filter((v) => !have.has(v.id))];
});
const checkedCount = computed(() => new Set([...videos.value.map((v) => v.id), ...older.checked.value]).size);
const NOUN = { all: ["video or Reel", "videos and Reels"], videos: ["video", "videos"], reels: ["Reel", "Reels"] } as const;
const nounFor = (n: number) => NOUN[props.type][n === 1 ? 0 : 1];
const checkedText = computed(() => `${checkedCount.value.toLocaleString()} ${nounFor(checkedCount.value)}`);
const backTo = (month: "long" | "short") => (older.back.value ? `, back to ${new Date(older.back.value).toLocaleDateString(undefined, { month, year: "numeric" })}` : "");
const matchCount = computed(() => `${items.value.length.toLocaleString()} ${items.value.length === 1 ? "match" : "matches"}`);
const searchText = computed(() => {
  if (looking.value) return `Searching older ${NOUN[props.type][1]} · ${checkedCount.value.toLocaleString()} checked${backTo("long")}`;
  // "All" only when Facebook gave the whole list.
  const where = !hasOlder.value && (!error.value || moreFailed.value) ? `all ${checkedText.value}` : older.back.value ? `${checkedText.value}${backTo("long")}` : `the newest ${checkedText.value}`;
  return `${matchCount.value} in ${where}${all.value ? ", and every photo and text post" : ""}`;
});
const searchTextShort = computed(() => (looking.value ? `${checkedCount.value.toLocaleString()} checked${backTo("short")}` : `${matchCount.value}${backTo("short")}`));
const noMatch = computed(() => {
  if (searchFailed.value) return { title: "The search stopped early", text: `${searchFailed.value} ${checkedText.value} checked.`, action: "Try again" };
  if (searchStopped.value) return { title: "No match so far", text: `${checkedText.value} checked${backTo("long")}.`, action: "Keep searching" };
  return { title: `No ${all.value ? "posts" : nounFor(2)} match “${props.query.trim()}”`, text: `All ${checkedText.value} on this Page${all.value ? ", and every photo and text post," : ""} were checked.`, action: null };
});
const searchOn = () => (looking.value ? older.stop() : void older.search());

// ---- Scheduled movies: on top, soonest first, from this app's own records (Figma 71) ----------------
const scheduled = ref<ScheduledVideo[]>([]);
/** What the page lists: pinned, scheduled, then Facebook's order. Each video shows once, whichever of them has it. */
const listed = computed<(PageVideo | ScheduledVideo)[]>(() => {
  const held = new Set(scheduled.value.map((v) => v.id));
  const live = new Map([...pinnedVideos.value, ...pool.value].map((v) => [v.id, v]));
  const top = pins.value.flatMap((p) => (held.has(p.videoId) ? [] : (live.get(p.videoId) ?? [])));
  for (const v of top) held.add(v.id);
  return [...top, ...scheduled.value, ...pool.value.filter((v) => !held.has(v.id))];
});
const planned = (v: PageVideo) => ("scheduledFor" in v ? (v as ScheduledVideo) : null);

// ---- "All": videos, Reels and posted photos in one list, newest first ---------------------------------
/** A posted photo post as a list item. `kind` tells it from a video; `id` can't clash with Facebook's. */
interface PhotoItem {
  kind: "photo";
  id: string;
  post: PhotoPostListItem;
  at: string;
}
const time = (iso: string | null) => (iso ? Date.parse(iso) : NaN);
const madeAt = (i: PageVideo | PhotoItem) => (i.kind === "photo" ? i.at : i.createdAt);
/** Newest first; one without a date keeps its place at the end. */
const newestFirst = (a: string | null, b: string | null) => (time(b) || 0) - (time(a) || 0);
const photos = computed<PhotoItem[]>(() =>
  // Not while Facebook's list is still loading: photos would show alone, then move when the videos arrive.
  all.value && props.postsLoaded && !freshLoading.value
    ? props.posts.filter((p) => p.status === "posted").map((p) => ({ kind: "photo", id: `photo:${p.id}`, post: p, at: p.postedAt ?? p.updatedAt }))
    : [],
);
/**
 * Scheduled movies, then what's published. One kind keeps Facebook's order, after its pinned videos. "All" sorts by date and holds back
 * anything older than the oldest video of a kind that has more pages: something not loaded yet may belong
 * above it, and this way "Load more" only ever adds to the bottom.
 */
const items = computed<(PageVideo | PhotoItem)[]>(() => {
  const hit = (i: PageVideo | PhotoItem) => (i.kind === "photo" ? matches(words.value, postText(i.post)) : matches(words.value, i.title, i.description));
  if (!all.value) return searching.value ? listed.value.filter(hit) : listed.value;
  const held = new Set(scheduled.value.map((v) => v.id));
  const live = pool.value.filter((v) => !held.has(v.id));
  if (searching.value) return [...scheduled.value, ...[...live, ...photos.value].sort((a, b) => newestFirst(madeAt(a), madeAt(b)))].filter(hit);
  const horizon = Math.max(0, ...kinds.value.filter((k) => next.value[k]).map((k) => oldest.value[k] ?? 0));
  const dated = [...live.map((v) => ({ at: v.createdAt, item: v as PageVideo | PhotoItem })), ...photos.value.map((p) => ({ at: p.at as string | null, item: p as PageVideo | PhotoItem }))];
  return [
    ...scheduled.value,
    ...dated
      .filter((d) => !horizon || !d.at || time(d.at) >= horizon)
      .sort((a, b) => newestFirst(a.at, b.at))
      .map((d) => d.item),
  ];
});
const photoLabel = (p: PhotoPostListItem) => p.caption.trim().split("\n")[0]?.trim() || p.prompt.trim().split("\n")[0]?.trim() || (p.kind === "text" ? "Text post" : "Photo");
const PHOTO_SHAPE: Record<Aspect, string> = { "16:9": "aspect-video", "9:16": "aspect-[9/16]", "1:1": "aspect-square", "4:5": "aspect-[4/5]" };
async function loadScheduled() {
  const pageId = page.value?.id;
  const mine = listRun;
  if (!pageId) return;
  try {
    // "video" has every scheduled movie, Reels included, so "all" asks for nothing more.
    const r = await api.scheduledVideos(pageId, kinds.value[0]!);
    if (mine === listRun) scheduled.value = r.videos; // skip answers for a list no longer shown
  } catch (e) {
    if (mine === listRun) error.value = e instanceof Error ? e.message : String(e);
  }
}
const now = ref(Date.now());
const clock = setInterval(() => {
  now.value = Date.now();
  // One just went live: it now belongs to Facebook's list. A video being watched is not cut off for it.
  if (!posting.value && !playingId.value && !dialogFor.value && scheduled.value.some((v) => Date.parse(v.scheduledFor) <= now.value)) {
    scheduled.value = scheduled.value.filter((v) => Date.parse(v.scheduledFor) > now.value);
    void load();
  }
}, 20_000);
const goesLive = (v: ScheduledVideo, year = true) => {
  const d = new Date(v.scheduledFor);
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(year && { year: "numeric" }) })} · ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
};
/** Not in the last minutes before its time, when Facebook may publish it at the same moment (the server checks too). */
const canPostNow = (v: ScheduledVideo) => Date.parse(v.scheduledFor) - now.value > 3 * 60_000;
/** The video the question is about (kept while the dialog closes), the one being posted, and why each was refused. */
const asking = ref<ScheduledVideo | null>(null);
const askOpen = ref(false);
const posting = ref<string | null>(null);
const refused = ref<Record<string, string>>({});
const announce = ref("");
function askPost(v: ScheduledVideo) {
  asking.value = v;
  askOpen.value = true;
}
async function postNow() {
  const v = asking.value;
  if (!v || posting.value) return;
  askOpen.value = false;
  posting.value = v.id;
  delete refused.value[v.id];
  announce.value = `Posting ${label(v)} to Facebook`;
  try {
    const { batch } = await api.postScheduledNow(v.batchId);
    announce.value = `${label(v)} is posted`;
    // Only if its list is still the one on screen.
    if (!scheduled.value.some((x) => x.id === v.id)) return;
    scheduled.value = scheduled.value.filter((x) => x.id !== v.id);
    const { batchId: _, scheduledFor: __, ...video } = v;
    if (!videos.value.some((x) => x.id === v.id)) videos.value = [{ ...video, createdAt: new Date().toISOString(), permalink: batch.fbPermalink }, ...videos.value];
  } catch (e) {
    refused.value[v.id] = e instanceof Error ? e.message : String(e);
  } finally {
    posting.value = null;
  }
}

/** The one video playing in its card, and the one open in the list view's dialog. */
const playingId = ref<string | null>(null);
const dialogFor = ref<PageVideo | null>(null);
/** Where the dialog starts: the floating player's spot after "Back to video", else the beginning. */
const dialogStart = ref(0);
function openDialog(v: PageVideo, at = 0) {
  dialogStart.value = at;
  dialogFor.value = v;
}

// Switching Pages (or the type) quickly starts several loads; only the newest may change the list.
let loadRun = 0;
let loadAbort: AbortController | null = null;

async function load(more = false) {
  if (!page.value) return;
  const mine = ++loadRun;
  loadAbort?.abort();
  const ctrl = (loadAbort = new AbortController());
  loading.value = true;
  freshLoading.value = !more;
  if (!more) {
    playingId.value = null;
    dialogFor.value = null;
  }
  error.value = null;
  moreFailed.value = false;
  const pageId = page.value.id;
  // "Load more" asks every kind that still has a page; a fresh list asks them all.
  const asked = kinds.value.filter((k) => !more || next.value[k]);
  const cursors = { ...next.value };
  // Together with a fresh list, so its cards don't move when the pins arrive.
  const [answers, [pinned]] = await Promise.all([
    Promise.allSettled(asked.map((k) => api.pageVideos(pageId, k, more ? cursors[k] : null, ctrl.signal))),
    Promise.allSettled(more ? [] : [api.pinnedVideos(pageId, all.value ? undefined : kinds.value[0], ctrl.signal)]),
  ]);
  try {
    if (mine !== loadRun) return;
    let merged = more ? [...videos.value] : [];
    const after: Partial<Record<VideoKind, string>> = more ? cursors : {};
    const reached: Partial<Record<VideoKind, number>> = more ? { ...oldest.value } : {};
    answers.forEach((a, i) => {
      const k = asked[i]!;
      if (a.status === "rejected") {
        // One kind failing doesn't hide the other; its cursor stays, so "Load more" asks again.
        error.value = a.reason instanceof Error ? a.reason.message : String(a.reason);
        return;
      }
      // Facebook's Videos list has the Reels in it too. Under "all" each shows once, as the Reel it is.
      const got = new Map(a.value.videos.map((v) => [v.id, v]));
      if (all.value) {
        if (k === "reel") merged = merged.map((v) => got.get(v.id) ?? v);
        for (const v of merged) got.delete(v.id);
      }
      merged = [...merged, ...got.values()];
      const times = a.value.videos.map((v) => time(v.createdAt)).filter((t) => t > 0);
      if (times.length) reached[k] = Math.min(...times);
      if (a.value.next) after[k] = a.value.next;
      else delete after[k];
      void loadStats(a.value.videos, k);
    });
    if (pinned?.status === "fulfilled") {
      saved.value = pinned.value.pins;
      pinnedVideos.value = pinned.value.videos;
      const listedIds = new Set(merged.map((v) => v.id));
      const older = pinned.value.videos.filter((v) => !listedIds.has(v.id));
      for (let i = 0; i < older.length; i += 50) void loadStats(older.slice(i, i + 50), kinds.value[0]!);
    } else if (pinned) error.value ??= pinned.reason instanceof Error ? pinned.reason.message : String(pinned.reason);
    if (more) {
      moreFailed.value = !!error.value;
      const added = merged.length - videos.value.length;
      if (added > 0) announce.value = `${added} more loaded`;
    }
    videos.value = merged;
    next.value = after;
    oldest.value = reached;
  } finally {
    if (mine === loadRun) {
      loading.value = false;
      freshLoading.value = false;
    }
  }
}

// ---- The next page loads by itself when the end of the list comes near ------------------------------------------
/** The row under the list. It is there, at one size, as long as there is more, so loading moves nothing. */
const endRow = ref<HTMLElement | null>(null);
/** Somewhat before the end, so scrolling rarely has to wait. */
const AHEAD = 400;
const nearEnd = () => !!endRow.value && endRow.value.getBoundingClientRect().top < window.innerHeight + AHEAD;
/** After a failure only the person asks again, so a Facebook limit isn't made worse. */
const loadNear = () => void (hasMore.value && !loading.value && !error.value && nearEnd() && load(true));
let endSeen: IntersectionObserver | undefined;
watch(
  endRow,
  (el) => {
    endSeen?.disconnect();
    if (!el) return;
    endSeen = new IntersectionObserver((e) => e.at(-1)!.isIntersecting && loadNear(), { rootMargin: `0px 0px ${AHEAD}px 0px` });
    endSeen.observe(el);
  },
  { flush: "post" },
);
// Still near the end once the new cards are drawn (a tall screen, or few cards): the observer won't speak again.
watch(loading, (on) => !on && requestAnimationFrame(() => requestAnimationFrame(loadNear)), { flush: "post" });
onBeforeUnmount(() => endSeen?.disconnect());

// ---- Views and reactions: fetched after the list so it never waits on them --------------------
const stats = ref<Record<string, VideoStats>>({});
async function loadStats(list: PageVideo[], k: VideoKind) {
  const pageId = page.value?.id;
  const mine = listRun;
  const ids = list.map((v) => v.id).filter((id) => /^\d+$/.test(id));
  if (!pageId || !ids.length) return;
  try {
    const r = await api.videoStats(pageId, k, ids);
    if (mine === listRun) stats.value = { ...stats.value, ...r.stats }; // skip answers for a list no longer shown
  } catch {
    // Counts are a nicety: without them the list still does its job, so it stays quiet.
  }
}
/** The counts Facebook reported for a video, or null when it reported none. */
const counts = (v: PageVideo) => {
  const s = stats.value[v.id];
  if (!s || (s.views === null && s.reactions === null)) return null;
  return [
    { icon: "eye" as const, value: s.views, unit: "views" },
    { icon: "heart" as const, value: s.reactions, unit: "reactions" },
  ].filter((c): c is { icon: "eye" | "heart"; value: number; unit: string } => c.value !== null);
};
// ---- Thumbnail results (Figma 73): a mark beside the views of videos whose newest thumbnail has one ------------
const results = ref<ThumbnailResults | null>(null);
async function loadResults() {
  const id = page.value?.id;
  if (!id) return;
  try {
    const r = await api.thumbnailResults(id);
    if (page.value?.id === id) results.value = r;
  } catch {
    // The list does its job without them; the Thumbnail results filter says when they can't be loaded.
  }
}
watch(() => page.value?.id, () => ((results.value = null), void loadResults()), { immediate: true });
const marks = computed(() => new Map(results.value?.changes.filter((c) => c.latest && hasMark(c)).map((c) => [c.videoId, c])));
const tip = computed(() => (results.value && bestKind(results.value.kinds)) || undefined);
const resultFor = ref<ThumbnailChange | null>(null);
function putBack(videoId: string, thumbnail: string | null) {
  const v = [...pool.value, ...pinnedVideos.value].find((x) => x.id === videoId);
  if (v) updated(v, thumbnail);
}
// ---- YouTube (Figma 86): which videos are there or on their way, and sending one -----------------------------
const copies = ref<Record<string, CopyMark>>({});
const canSendToYouTube = ref(false);
const youtube = useYouTubeStore();
let copiesTimer: ReturnType<typeof setTimeout> | undefined;
async function loadCopies() {
  clearTimeout(copiesTimer);
  const id = page.value?.id;
  if (!id || !store.isOwner) return;
  try {
    const r = await youtubeApi.copies(id);
    if (page.value?.id !== id) return;
    copies.value = r.copies;
    canSendToYouTube.value = r.canSend;
  } catch {
    // The list does its job without them.
  }
  clearTimeout(copiesTimer);
  if (Object.values(copies.value).some((c) => MOVING.has(c.status))) copiesTimer = setTimeout(() => (isAway() ? (copiesTimer = setTimeout(loadCopies, 30_000)) : void loadCopies()), 30_000);
}
/** The ring asks more often: the same number here. */
watch(() => youtube.uploads, (list) => {
  for (const u of list) if (u.videoId && u.pageId === page.value?.id) copies.value[u.videoId] = { status: u.status, progress: u.progress, url: u.url };
});
const MOVING = new Set(["waiting", "queued", "uploading", "processing"]);
watch(() => page.value?.id, () => ((copies.value = {}), (canSendToYouTube.value = false), void loadCopies()), { immediate: true });
onBeforeUnmount(() => clearTimeout(copiesTimer));
const failedCopy = (v: PageVideo) => ["failed", "refused"].includes(copies.value[v.id]?.status ?? "");
/** There and watchable: YouTube gives a link while it is still processing, which is too early. */
const onYouTube = (v: PageVideo) => copies.value[v.id]?.status === "done" && !!copies.value[v.id]!.url;
const copyText = (v: PageVideo) => {
  const c = copies.value[v.id]!;
  return c.status === "uploading" ? `YouTube ${Math.floor((c.progress ?? 0) * 100)}%` : c.status === "processing" ? "YouTube processing" : "YouTube waiting";
};
const offersYouTube = (v: PageVideo) => canSendToYouTube.value && !planned(v) && !copies.value[v.id];
const youtubeFor = ref<PageVideo | null>(null);
const youtubeOpen = ref(false);
async function toYouTube(v: PageVideo) {
  youtubeFor.value = v;
  await nextTick(); // the drawer has to be there, closed, to slide in and load
  youtubeOpen.value = true;
}
const youtubeInfo = computed(() => {
  const v = youtubeFor.value!;
  return { title: label(v), text: v.description ?? "", about: [about(v), day(v.createdAt)].filter(Boolean).join(" · "), thumbnail: v.thumbnail };
});

const compactFmt = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const compact = (n: number) => compactFmt.format(n);

// ---- One open panel at a time ---------------------------------------------------------
type Mode = "frames" | "artwork"; // "frames": Facebook's own stills, for a video that can't be opened here
const open = ref<{ id: string; mode: Mode } | null>(null);
const frames = ref<Frame[]>([]);
const artworks = ref<Artwork[]>([]);
const chosen = ref<string | null>(null); // frame id or artwork id
const busy = ref<"loading" | "applying" | "generating" | null>(null);
const panelError = ref<string | null>(null);
const done = ref<string | null>(null); // video id that just got a new thumbnail

// The drawer keeps showing the last video and mode while it slides out, so content doesn't vanish mid-animation.
const shown = ref<{ video: PageVideo; mode: Mode } | null>(null);

// Defined before the Page watcher below, which calls close() during setup.
const gen = useStopGeneration();

function close() {
  if (busy.value === "applying") return;
  gen.stop(); // closing mid-generation stops it rather than leaving it running
  open.value = null;
  busy.value = null;
}

async function toggle(v: PageVideo, mode: Mode) {
  frames.value = [];
  artworks.value = [];
  chosen.value = null;
  panelError.value = null;
  open.value = { id: v.id, mode };
  shown.value = { video: v, mode };
  busy.value = "loading";
  try {
    if (mode === "frames") {
      frames.value = (await api.videoFrames(page.value!.id, v.id)).frames;
      chosen.value = null;
    } else {
      artTitle.value = "";
      artNotes.value = "";
      resetModel();
      aspect.value = kindAspect(v.kind);
      void loadRatings();
      artworks.value = (await api.videoArtwork(page.value!.id, v.id)).artwork;
      chosen.value = artworks.value[0]?.id ?? null;
      artTitle.value = artworks.value[0]?.title ?? ""; // carry on with the title of the latest draft
    }
  } catch (e) {
    panelError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

// Generating overlay: tiles are cut from the picture being replaced, then ripple away to reveal the new one.
const tileSrc = ref<string | undefined>();
const revealing = ref(false);
let revealTimer: ReturnType<typeof setTimeout> | undefined;

async function generate(v: PageVideo) {
  tileSrc.value = chosenArtwork.value ? artworkUrl(chosenArtwork.value.id) : (v.thumbnail ?? undefined);
  revealing.value = false;
  clearTimeout(revealTimer);
  busy.value = "generating";
  panelError.value = null;
  try {
    const direction = { title: artTitle.value.trim(), instructions: artNotes.value.trim() };
    const { artwork } = await api.generateArtwork(page.value!.id, v.id, v.kind, imageModel.value, aspect.value, direction, gen.begin());
    if (!artTitle.value.trim()) artTitle.value = artwork.title ?? ""; // show the title the AI picked; still editable
    artworks.value = [artwork, ...artworks.value];
    chosen.value = artwork.id;
    revealing.value = true;
    revealTimer = setTimeout(() => (revealing.value = false), 1100);
  } catch (e) {
    if (!gen.handled(e)) panelError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

function updated(v: PageVideo, thumbnail: string | null) {
  v.thumbnail = thumbnail ?? v.thumbnail;
  done.value = v.id;
  void loadResults(); // the old mark no longer speaks for this thumbnail
  setTimeout(() => done.value === v.id && (done.value = null), 6000);
}

async function apply(v: PageVideo) {
  if (!open.value || !chosen.value) return;
  busy.value = "applying";
  panelError.value = null;
  try {
    let r: { thumbnail: string | null };
    if (open.value.mode === "frames") r = await api.useFrame(page.value!.id, v.id, chosen.value!);
    else {
      const titled = canvasEl.value ? await canvasJpegBase64(canvasEl.value) : undefined;
      r = await api.useArtwork(chosen.value!, titled);
    }
    updated(v, r.thumbnail);
    busy.value = null;
    close();
  } catch (e) {
    panelError.value = e instanceof Error ? e.message : String(e);
    busy.value = null;
  }
}

// ---- Thumbnail maker: a frame or an image, with words -------------------------------------------
const making = ref<PageVideo | null>(null);
const makerOpen = ref(false);
const maker = ref<InstanceType<typeof ThumbnailMaker> | null>(null);
const makerSize = ref<{ width: number | null; height: number | null }>({ width: null, height: null });
const makerSaving = ref(false);
const makerError = ref<string | null>(null);
watch(makerOpen, () => (makerError.value = null));
const imageInput = ref<HTMLInputElement | null>(null);
let imageFor: PageVideo | null = null;

async function make(v: PageVideo, image?: File) {
  if (making.value?.id !== v.id) {
    making.value = v;
    makerSize.value = { width: null, height: null };
    // Facebook doesn't list a video's size. The current thumbnail's shape stands in until the video opens.
    if (v.thumbnail)
      void loadImage(v.thumbnail)
        .then((i) => making.value?.id === v.id && (makerSize.value = { width: i.naturalWidth, height: i.naturalHeight }))
        .catch(() => undefined);
    await nextTick();
  }
  if (image) await maker.value?.openImage(image);
  else maker.value?.openFrame();
}
function chooseImage(v: PageVideo) {
  imageFor = v;
  imageInput.value?.click();
}
function imageChosen(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file && imageFor) void make(imageFor, file);
}
/** A short title starts the words; a long caption would only fill the picture. */
const makerTitle = computed(() => {
  const t = making.value ? making.value.title || making.value.description?.split("\n")[0] || "" : "";
  return t.length <= 48 ? t : "";
});
async function saveMade(jpeg: Blob, source: "frame" | "upload", worded: boolean) {
  const v = making.value;
  if (!v || !page.value) return;
  makerSaving.value = true;
  makerError.value = null;
  try {
    const r = await api.useImage(page.value.id, v.id, await blobBase64(jpeg), source === "upload" ? "upload" : worded ? "frame_text" : "frame");
    updated(v, r.thumbnail);
    makerOpen.value = false;
  } catch (e) {
    makerError.value = e instanceof Error ? e.message : String(e);
  } finally {
    makerSaving.value = false;
  }
}
function facebookFrames() {
  makerOpen.value = false;
  if (making.value) void toggle(making.value, "frames");
}

watch(
  [() => page.value?.id, () => props.type],
  () => {
    listRun++;
    close();
    making.value = null;
    makerOpen.value = false;
    videos.value = [];
    scheduled.value = [];
    saved.value = [];
    leaving.value.clear();
    pinnedVideos.value = [];
    pinFailed.value = {};
    refused.value = {};
    askOpen.value = false;
    stats.value = {};
    next.value = {};
    void load();
    void loadScheduled();
  },
  { immediate: true },
);

const chosenArtwork = computed(() => artworks.value.find((a) => a.id === chosen.value) ?? null);

// ---- AI artwork: the model paints the title in; nothing is drawn on in the browser ----------------
// What the art generator is told for the next image: the title to paint and extra direction.
const artTitle = ref("");
const artNotes = ref("");
// Default image model (remembered on this device); every time the artwork drawer opens it starts on it.
// The pick inside the drawer only applies to that session unless "Use as default" is pressed.
const { imageModel, defaultModel, currentModel, reset: resetModel } = useImageModelChoice();
// Shape of the next draft (or of the uploaded image). Starts on Facebook's own shape for the video type each time the drawer opens.
const kindAspect = (k: string): Aspect => (k === "reel" ? "9:16" : "16:9");
const aspect = ref<Aspect>("16:9");
const FRAME: Record<Aspect, string> = {
  "16:9": "aspect-video w-full",
  "9:16": "mx-auto aspect-[9/16] h-[60vh] max-w-full",
  "1:1": "mx-auto aspect-square h-[min(60vh,32rem)] max-w-full",
  "4:5": "mx-auto aspect-[4/5] h-[60vh] max-w-full",
};
const ratings = ref<Record<string, { average: number; count: number }>>({});
const loadRatings = () =>
  api
    .modelRatings()
    .then((r) => (ratings.value = r.ratings))
    .catch(() => undefined);
const ratingBusy = ref(false);
const deleting = ref<string | null>(null);
async function removeDraft(a: Artwork) {
  if (!confirm(`Delete this ${modelById(a.model)?.label ?? ""} draft? It can't be brought back.`)) return;
  deleting.value = a.id;
  try {
    await api.deleteArtwork(a.id);
    const i = artworks.value.findIndex((x) => x.id === a.id);
    artworks.value = artworks.value.filter((x) => x.id !== a.id);
    if (chosen.value === a.id) chosen.value = artworks.value[Math.min(i, artworks.value.length - 1)]?.id ?? null;
  } catch (e) {
    panelError.value = e instanceof Error ? e.message : String(e);
  } finally {
    deleting.value = null;
  }
}
async function rate(a: Artwork, value: number | null) {
  const before = a.rating;
  a.rating = value; // optimistic
  ratingBusy.value = true;
  try {
    Object.assign(a, (await api.rateArtwork(a.id, value)).artwork);
    await loadRatings();
  } catch (e) {
    a.rating = before;
    panelError.value = e instanceof Error ? e.message : String(e);
  } finally {
    ratingBusy.value = false;
  }
}
/** "GPT Image 2 · 1,204 in / 6,310 out tokens · $0.196" */
const usageLine = (a: Artwork) => {
  const m = modelById(a.model);
  const parts = [m?.label ?? a.model];
  if (a.tokensIn != null && a.tokensOut != null) parts.push(`${a.tokensIn.toLocaleString()} in / ${a.tokensOut.toLocaleString()} out tokens`);
  const c = formatCost(a.costUsd);
  parts.push(c ? `${c}${a.tokensIn == null ? " per image" : ""}` : "cost not reported");
  return parts.join(" · ");
};
const canvasEl = ref<HTMLCanvasElement | null>(null);
const images = new Map<string, Promise<HTMLImageElement>>();
const setCanvas = (el: unknown) => (canvasEl.value = (el as HTMLCanvasElement | null) ?? null);
// The chosen draft, cropped to its shape.
watch(
  [chosenArtwork, canvasEl],
  async () => {
    const a = chosenArtwork.value;
    const canvas = canvasEl.value;
    const v = listed.value.find((x) => x.id === open.value?.id);
    if (!a || !canvas || !v) return;
    if (!images.has(a.id)) images.set(a.id, loadImage(artworkUrl(a.id)));
    try {
      drawCropped(canvas, await images.get(a.id)!, a.aspect ?? kindAspect(v.kind));
    } catch (e) {
      images.delete(a.id);
      panelError.value = e instanceof Error ? e.message : String(e);
    }
  },
  { flush: "post" },
);
// ---- Layout: one-column list or masonry cards, remembered on this device ---------------------
type Layout = "list" | "cards";
const LAYOUTS: { v: Layout; l: string; icon: IconName }[] = [
  { v: "list", l: "List", icon: "list" },
  { v: "cards", l: "Cards", icon: "cards" },
];
const layout = ref<Layout>(localStorage.getItem("videosLayout") === "list" ? "list" : "cards");

// "Back to video" from the floating player: the cards take it back themselves; the list view has no player in
// its rows, so it opens the dialog where the video left off. A video no longer in the list is let go.
const player = usePlayerStore();
watch(
  [() => player.resume, items, layout, loading],
  () => {
    const r = player.resume;
    if (!r || layout.value !== "list") return;
    const v = items.value.find((i): i is PageVideo => i.kind !== "photo" && i.id === r.videoId);
    if (v) {
      player.resume = null;
      openDialog(v, r.startAt);
    } else if (!loading.value && items.value.length) player.resume = null;
  },
  { immediate: true },
);
watch(layout, (v) => {
  localStorage.setItem("videosLayout", v);
  closeMenu();
});

type Action = "upload" | "frame" | "artwork";
function act(v: PageVideo, action: Action) {
  if (action === "artwork") void toggle(v, "artwork");
  else if (action === "upload") chooseImage(v);
  else if (v.playable === false) void toggle(v, "frames"); // no file to take a frame from
  else void make(v);
}
const ACTIONS: { mode: Action; icon: IconName; short: string; label: string }[] = [
  {
    mode: "upload",
    icon: "upload",
    short: "Upload",
    label: "Upload an image",
  },
  {
    mode: "frame",
    icon: "film",
    short: "Take a frame",
    label: "Take a frame",
  },
  {
    mode: "artwork",
    icon: "sparkles",
    short: "Generate artwork",
    label: "Generate artwork",
  },
];

// Masonry: cards are dealt across columns in order, so the newest stay along the top and
// "Load more" adds to the bottom of each column without reshuffling what's already there.
const CARD_MIN_WIDTH = 240;
const gridEl = ref<HTMLElement | null>(null);
const cols = ref(3);
// Phones always get two columns (cards about 165px wide), like a photo grid.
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
const columns = computed(() => {
  const out: (PageVideo | PhotoItem)[][] = Array.from({ length: cols.value }, () => []);
  items.value.forEach((v, i) => out[i % cols.value]!.push(v));
  return out;
});

// ---- Card menu: one open at a time -----------------------------------------------------------
const menuFor = ref<string | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const setMenu = (el: unknown) => (menuEl.value = (el as HTMLElement | null) ?? null);
let menuTrigger: HTMLElement | null = null;
const menuItems = () => Array.from(menuEl.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

function closeMenu(refocus = false) {
  if (!menuFor.value) return;
  menuFor.value = null;
  if (refocus) menuTrigger?.focus();
}
/** On phones the options are a sheet at the bottom of the screen, for the list's rows and the cards alike. */
const sheetFor = ref<PageVideo | null>(null);
const sheetOpen = ref(false);
async function openSheet(v: PageVideo) {
  sheetFor.value = v;
  await nextTick(); // the sheet has to be there, closed, to slide in
  sheetOpen.value = true;
}
async function pickFromSheet(action: Action | "pin" | "youtube") {
  sheetOpen.value = false;
  await nextTick(); // focus is back on the options button, where the next drawer returns it
  pick(sheetFor.value!, action);
}
async function toggleMenu(v: PageVideo, e: MouseEvent) {
  if (window.matchMedia("(width < 48rem)").matches) return openSheet(v);
  if (menuFor.value === v.id) return closeMenu();
  menuTrigger = e.currentTarget as HTMLElement;
  menuFor.value = v.id;
  await nextTick();
  menuItems()[0]?.focus();
}
function onMenuKey(e: KeyboardEvent) {
  const items = menuItems();
  const i = items.indexOf(document.activeElement as HTMLElement);
  const to = {
    ArrowDown: (i + 1) % items.length,
    ArrowUp: (i - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  }[e.key];
  if (to !== undefined) {
    e.preventDefault();
    items[to]?.focus();
  } else if (e.key === "Escape") {
    e.stopPropagation();
    closeMenu(true);
  } else if (e.key === "Tab") closeMenu();
}
function pick(v: PageVideo, action: Action | "pin" | "youtube") {
  closeMenu();
  if (action === "youtube") return toYouTube(v);
  if (action === "pin") return void togglePin(v);
  act(v, action);
}
const onOutside = (e: MouseEvent) => {
  if (menuFor.value && !(e.target as Element | null)?.closest?.("[data-video-menu]")) closeMenu();
};
onMounted(() => document.addEventListener("mousedown", onOutside));
onBeforeUnmount(() => {
  loadRun++;
  loadAbort?.abort();
  clearInterval(clock);
  document.removeEventListener("mousedown", onOutside);
  gridObserver?.disconnect();
});

const REEL_NOTE = "Facebook doesn't document whether this changes a Reel's cover. After using one, open the Reel to check.";
const DRAWER_TITLE: Record<Mode, string> = {
  frames: "Facebook's frames",
  artwork: "Generate artwork",
};

// ---- The edge-to-edge card (Figma 74) ------------------------------------------------------------------
/** The card whose video is playing with nothing over it: its labels and menu fade with the player's controls. */
const quietId = ref<string | null>(null);
/** Each thumbnail's own width / height. Facebook's list doesn't give a video's shape, so the picture says it. */
const shapes = ref(new Map<string, number>());
const onShape = (v: PageVideo, e: Event) => {
  const { naturalWidth: w, naturalHeight: h } = e.target as HTMLImageElement;
  if (w && h) shapes.value.set(v.id, w / h);
};
/** Low cards, where a second title line would reach the labels at the top. */
const wide = computed(() => new Set([...shapes.value].filter(([, r]) => r > 1.2).map(([id]) => id)));
/** Kind and length, beside the play button. */
const about = (v: PageVideo) => [v.kind === "reel" ? "Reel" : "Video", v.lengthSec ? duration(v.lengthSec) : ""].filter(Boolean).join(" · ");
const hasAction = (v: PageVideo) => {
  const p = planned(v);
  return !!p && (posting.value === v.id || canPostNow(p));
};

const label = (v: PageVideo) => v.title || v.description?.split("\n")[0] || "Untitled";
const day = (iso: string | null, year = true) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        ...(year && { year: "numeric" }),
      })
    : "";
const draftHover = useDraftHover();
/** Spoken summary of a draft, matching the hover card: model, rating, cost, date, whether it is used. */
const draftLabel = (a: Artwork) =>
  [
    `${modelById(a.model)?.label ?? "Draft"} draft from ${day(a.createdAt)}`,
    a.rating ? `rated ${a.rating} of 5` : "not rated",
    formatCost(a.costUsd),
    a.appliedAt ? "used" : "",
  ]
    .filter(Boolean)
    .join(", ");

/** Placeholders only while nothing found so far is on the page. */
const olderSkeleton = useSkeleton(() => looking.value && !items.value.length, 0);
/** The button in use may go away with its state: the keyboard goes to the one that takes its place, or to the result. */
watch([looking, searchFailed], async () => {
  if (!document.activeElement?.matches("[data-search-on]")) return;
  await nextTick();
  (document.querySelector<HTMLElement>("[data-search-on]") ?? document.querySelector<HTMLElement>("[data-search-said]"))?.focus();
});
/** Read out once it settles, not on every letter or batch. */
let sayTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => (searching.value && !looking.value && !freshLoading.value ? (items.value.length ? searchText.value : noMatch.value.title) : ""),
  (text) => {
    clearTimeout(sayTimer);
    if (text) sayTimer = setTimeout(() => (announce.value = text), 700);
  },
);
onBeforeUnmount(() => clearTimeout(sayTimer));
/** Nothing published at all. The host hides its filters then, so it is told. */
const nothing = computed(() => props.type === "all" && !searching.value && props.postsLoaded && !loading.value && !error.value && !items.value.length);
const emit = defineEmits<{ nothing: [is: boolean]; clear: [] }>();
watch(nothing, (is) => emit("nothing", is), { immediate: true });
</script>

<template>
  <div class="min-w-0">
  <NoPage v-if="!page" />

  <template v-else>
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

    <p v-if="error && !moreFailed" role="alert" class="notice notice-bad mb-4">
      {{ error }}
    </p>

    <VideosSkeleton v-if="skeleton && !scheduled.length" :layout="layout" :reels="type === 'reels'" />
    <ul v-else-if="items.length && layout === 'list'" class="fade-in divide-y divide-line border-y border-line">
      <li v-for="v in items" :key="v.id">
        <!-- A posted photo: its picture, its first line and where it is. No player, counts or thumbnail tools. -->
        <div v-if="v.kind === 'photo'" class="flex items-center gap-4 px-4 py-3 transition-colors max-md:items-start max-md:gap-3 max-md:px-0 hoverable:focus-within:bg-raised hoverable:hover:bg-raised">
          <RouterLink :to="{ name: 'post', params: { id: v.post.id } }" tabindex="-1" aria-hidden="true" class="grid h-[81px] w-36 shrink-0 max-md:h-[72px] max-md:w-32 place-items-center overflow-hidden rounded-md bg-black">
            <span v-if="v.post.kind === 'text'" class="grid size-full place-items-center bg-raised text-fg-3"><Icon name="edit" :size="20" /></span>
            <img v-else-if="v.post.imageId" :src="aiImageUrl(v.post.imageId)" alt="" class="size-full object-contain" loading="lazy" />
            <span v-else class="flex flex-col items-center gap-1 text-cap text-fg-3"><Icon name="image" /> No picture</span>
          </RouterLink>
          <div class="min-w-0 flex-1">
            <RouterLink :to="{ name: 'post', params: { id: v.post.id } }" class="block truncate text-body font-medium hover:underline">{{ photoLabel(v.post) }}</RouterLink>
            <MatchLine v-if="searching" :query="query" :title="photoLabel(v.post)" :text="postText(v.post)" />
            <p class="tnum mt-0.5 text-cap text-fg-3">
              {{ v.post.kind === "text" ? "Text" : "Photo" }} · {{ day(v.at) }}
              <a v-if="v.post.permalink" :href="v.post.permalink" target="_blank" rel="noopener noreferrer" class="ml-1 inline-flex items-center gap-0.5 hover:text-fg" aria-label="View on Facebook">
                · Facebook <Icon name="arrow-up-right" :size="12" />
              </a>
            </p>
          </div>
        </div>
        <div
          v-else
          class="group relative flex items-center gap-4 px-4 py-3 transition-colors max-md:items-start max-md:gap-3 max-md:px-0 hoverable:focus-within:bg-raised hoverable:hover:bg-raised"
          :class="[open?.id === v.id && 'hoverable:bg-raised', planned(v) && 'max-sm:flex-wrap']"
        >
          <!-- Thumbnail -->
          <div class="relative grid h-[81px] w-36 shrink-0 max-md:h-[72px] max-md:w-32 place-items-center overflow-hidden rounded-md bg-black">
            <img v-if="v.thumbnail" :src="v.thumbnail" alt="" class="size-full" :class="v.kind === 'reel' ? 'object-contain' : 'object-cover'" loading="lazy" />
            <span v-else class="flex flex-col items-center gap-1 text-cap text-fg-3"><Icon name="image" /> No thumbnail</span>
            <VideoPlayer v-if="page && v.playable !== false" compact :page-id="page.id" :video-id="v.id" :label="label(v)" :length-sec="v.lengthSec" :current="false" @start="openDialog(v)" />
            <span v-if="done === v.id" class="absolute inset-x-0 bottom-0 bg-ok-soft/90 py-0.5 text-center text-cap text-ok" role="status">Updated</span>
          </div>

          <div class="min-w-0 flex-1">
            <RouterLink v-if="planned(v)" :to="{ name: 'batch', params: { id: planned(v)!.batchId } }" class="block truncate text-body font-medium hover:underline">{{ label(v) }}</RouterLink>
            <p v-else class="truncate text-body font-medium">{{ label(v) }}</p>
            <MatchLine v-if="searching" :query="query" :title="label(v)" :text="v.description" />
            <p v-if="planned(v)" class="tnum mt-0.5 text-cap font-medium text-warn">Goes live {{ goesLive(planned(v)!) }}</p>
            <p class="tnum mt-0.5 text-cap text-fg-3">
              <template v-if="pinnedIds.has(v.id)"><Icon name="pin" :size="14" class="mr-1 inline-block align-[-2px] text-fg" /><span class="text-fg">Pinned</span> · </template
              >{{ v.kind === "reel" ? "Reel" : "Video" }}<template v-if="v.createdAt"> · {{ day(v.createdAt) }}</template
              ><template v-if="v.lengthSec"> · {{ duration(v.lengthSec) }}</template>
              <br class="md:hidden" />
              <a v-if="v.permalink" :href="v.permalink" target="_blank" rel="noopener noreferrer" class="ml-1 inline-flex items-center gap-0.5 hover:text-fg max-md:ml-0">
                <span class="max-md:hidden">·</span> Facebook <Icon name="arrow-up-right" :size="12" />
              </a>
              <span v-if="copies[v.id] && !failedCopy(v)" class="whitespace-nowrap"> · <YouTubeMark v-if="onYouTube(v)" :url="copies[v.id]!.url!" :label="label(v)" /><template v-else>{{ copyText(v) }}</template></span>
            </p>
            <p v-if="failedCopy(v) && !planned(v)" class="mt-0.5 text-cap text-bad">YouTube upload failed. <button type="button" class="relative font-medium underline max-md:after:absolute max-md:after:-inset-x-2 max-md:after:-inset-y-3.5 max-md:after:content-['']" aria-haspopup="dialog" @click="toYouTube(v)">See why</button></p>
            <p v-if="refused[v.id] || pinFailed[v.id]" role="alert" class="mt-1 text-cap text-bad">{{ refused[v.id] || pinFailed[v.id] }}</p>
            <p v-if="(counts(v) || marks.has(v.id)) && !planned(v)" class="tnum mt-1.5 flex items-center gap-3 text-cap text-fg-2">
              <template v-for="c in counts(v) ?? []" :key="c.unit">
                <span class="inline-flex items-center gap-1" :title="`${c.value.toLocaleString()} ${c.unit}`">
                  <Icon :name="c.icon" :size="14" class="text-fg-3" />
                  {{ compact(c.value) }}<span class="sr-only"> {{ c.unit }}</span>
                </span>
                <ThumbnailMark v-if="c.icon === 'eye' && marks.has(v.id)" class="-ml-1.5" :change="marks.get(v.id)!" @open="resultFor = marks.get(v.id)!" />
              </template>
              <ThumbnailMark v-if="marks.has(v.id) && !counts(v)?.some((c) => c.icon === 'eye')" :change="marks.get(v.id)!" @open="resultFor = marks.get(v.id)!" />
            </p>
          </div>

          <div v-if="planned(v)" class="flex shrink-0 items-center gap-4 max-sm:w-full max-sm:justify-between">
            <span class="scheduled-tag"><Icon name="clock" :size="14" /> Scheduled</span>
            <span v-if="posting === v.id" class="flex h-8 shrink-0 items-center gap-2 text-small text-fg-2"><span class="spinner" aria-hidden="true" /> Posting to Facebook…</span>
            <button v-else-if="canPostNow(planned(v)!)" type="button" class="btn btn-secondary h-8 shrink-0 text-small max-md:h-11" :disabled="!!posting" @click="askPost(planned(v)!)">
              {{ refused[v.id] ? "Try again" : "Post now" }}
            </button>
          </div>
          <!-- With a mouse the actions lie over the row's right edge and wait for hover or keyboard focus, so titles get the full width.
               Touch screens can't rely on hover, so there they stay in the row, always visible; phones get one options button.
               A scheduled movie has Post now there instead; its thumbnail is changed from its card. -->
          <div
            v-else
            class="flex shrink-0 flex-wrap justify-end gap-1.5 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 max-md:hidden hoverable:absolute hoverable:inset-y-0 hoverable:right-0 hoverable:flex-nowrap hoverable:items-center hoverable:bg-[linear-gradient(to_right,transparent,var(--color-raised)_2.5rem)] hoverable:pr-4 hoverable:pl-14 hoverable:opacity-0"
            :class="open?.id === v.id && 'opacity-100!'"
          >
            <button type="button" class="btn btn-secondary h-8 text-small" :data-video-focus="v.id" :aria-label="`${pinnedIds.has(v.id) ? 'Unpin' : 'Pin to top:'} ${label(v)}`" @click="togglePin(v)">
              <Icon :name="pinnedIds.has(v.id) ? 'unpin' : 'pin'" /> {{ pinnedIds.has(v.id) ? "Unpin" : "Pin" }}
            </button>
            <button v-if="offersYouTube(v)" type="button" class="btn btn-secondary h-8 text-small" aria-haspopup="dialog" :aria-label="`Post to YouTube: ${label(v)}`" @click="toYouTube(v)"><Icon name="send" /> YouTube</button>
            <button
              v-for="a in ACTIONS"
              :key="a.mode"
              class="btn h-8 text-small"
              :class="a.mode === 'artwork' && !v.thumbnail ? 'btn-primary' : 'btn-secondary'"
              aria-haspopup="dialog"
              @click="act(v, a.mode)"
            >
              <Icon :name="a.icon" /> {{ a.short }}
            </button>
          </div>
          <button
            v-if="!planned(v)"
            type="button"
            class="-mr-3 grid size-[44px] shrink-0 place-items-center self-start rounded-md text-fg-2 transition-colors hover:bg-hover md:hidden"
            aria-haspopup="dialog"
            :data-video-focus="v.id"
            :aria-label="`Options for ${label(v)}`"
            @click="openSheet(v)"
          >
            <Icon name="menu" />
          </button>
        </div>
      </li>
    </ul>

    <div v-else-if="items.length" ref="gridEl" role="list" class="fade-in flex items-start gap-4 max-md:gap-2.5">
      <div v-for="(col, ci) in columns" :key="ci" role="presentation" class="flex min-w-0 flex-1 flex-col gap-4 max-md:gap-2.5">
        <template v-for="v in col" :key="v.id">
        <!-- Edge to edge (Figma 74): the picture or video is the card, and its details lie over its foot. -->
        <article v-if="v.kind === 'photo'" role="listitem" class="panel relative overflow-hidden">
          <RouterLink :to="{ name: 'post', params: { id: v.post.id } }" tabindex="-1" aria-hidden="true" class="block bg-black" :class="PHOTO_SHAPE[v.post.aspect] ?? 'aspect-[4/5]'">
            <span v-if="v.post.kind === 'text'" class="grid size-full place-items-center bg-raised text-fg-3"><Icon name="edit" :size="24" /></span>
            <img v-else-if="v.post.imageId" :src="aiImageUrl(v.post.imageId)" alt="" class="block size-full object-cover" loading="lazy" />
            <span v-else class="flex size-full flex-col items-center justify-center gap-1 text-cap text-fg-3"><Icon name="image" /> No picture</span>
          </RouterLink>
          <div class="card-foot pointer-events-none absolute inset-x-0 bottom-0 px-3 pb-2.5 max-md:px-2.5">
            <p class="line-clamp-2 text-body font-medium text-white [overflow-wrap:anywhere]">
              <RouterLink :to="{ name: 'post', params: { id: v.post.id } }" class="pointer-events-auto hover:underline">{{ photoLabel(v.post) }}</RouterLink>
            </p>
            <p class="tnum mt-0.5 text-cap text-fg-2">
              {{ v.post.kind === "text" ? "Text" : "Photo" }} · <span class="max-md:hidden">{{ day(v.at) }}</span><span class="md:hidden">{{ day(v.at, false) }}</span>
              <a v-if="v.post.permalink" :href="v.post.permalink" target="_blank" rel="noopener noreferrer" class="pointer-events-auto ml-1 inline-flex items-center gap-0.5 hover:text-fg" aria-label="View on Facebook">
                · Facebook <Icon name="arrow-up-right" :size="12" />
              </a>
            </p>
          </div>
        </article>
        <article v-else role="listitem" class="panel relative" :class="menuFor === v.id && 'z-10'">
          <div
            class="relative w-full overflow-hidden rounded-[9px] bg-black"
            :class="[refused[v.id] ? 'min-h-72' : planned(v) ? 'min-h-[168px] max-md:min-h-[204px]' : 'min-h-[168px]']"
            :style="{ aspectRatio: v.kind === 'reel' ? 9 / 16 : (shapes.get(v.id) ?? 16 / 9), '--strip-top': wide.has(v.id) ? '40px' : undefined }"
          >
            <!-- Out of flow: the card's shape and least height rule, and the picture fills them. -->
            <img v-if="v.thumbnail" :src="v.thumbnail" alt="" class="absolute inset-0 size-full object-cover" loading="lazy" @load="onShape(v, $event)" />
            <span v-else class="absolute inset-x-0 top-1/4 flex flex-col items-center gap-1 text-cap text-fg-3"><Icon name="image" /> No thumbnail</span>
            <VideoPlayer
              cover
              :page-id="page.id"
              :video-id="v.id"
              :label="label(v)"
              :length-sec="v.lengthSec"
              :about="about(v)"
              :playable="v.playable !== false"
              :current="playingId === v.id"
              :float="{ tall: v.kind === 'reel', thumbnail: v.thumbnail }"
              @start="playingId = v.id"
              @quiet="(on) => (quietId = on ? v.id : quietId === v.id ? null : quietId)"
            >
              <template #details="{ active }">
                <p class="text-body font-medium [overflow-wrap:anywhere]" :class="wide.has(v.id) || active ? 'line-clamp-1' : 'line-clamp-2'">
                  <RouterLink v-if="planned(v)" :to="{ name: 'batch', params: { id: planned(v)!.batchId } }" class="hover:underline" :class="quietId !== v.id && 'pointer-events-auto'">{{ label(v) }}</RouterLink>
                  <template v-else>{{ label(v) }}</template>
                </p>
                <template v-if="!active">
                  <p v-if="planned(v)" class="tnum mt-0.5 text-cap font-medium text-warn">
                    <span class="max-md:hidden">Goes live {{ goesLive(planned(v)!) }}</span
                    ><span class="md:hidden"><span class="sr-only">Goes live </span>{{ goesLive(planned(v)!, false) }}</span>
                  </p>
                  <p v-else-if="v.createdAt || v.permalink || pinnedIds.has(v.id)" class="tnum mt-0.5 text-cap text-fg-2">
                    <template v-if="pinnedIds.has(v.id)"><Icon name="pin" :size="14" class="mr-1 inline-block align-[-2px] text-fg" /><span class="text-fg max-md:sr-only">Pinned</span><span class="max-md:hidden"> · </span></template>
                    <span class="max-md:hidden">{{ day(v.createdAt) }}</span><span class="md:hidden">{{ day(v.createdAt, false) }}</span>
                    {{ " " }}<a v-if="v.permalink" :href="v.permalink" target="_blank" rel="noopener noreferrer" class="pointer-events-auto mr-1 inline-flex items-center gap-0.5 hover:text-fg">
                      <template v-if="v.createdAt">· </template>Facebook <Icon name="arrow-up-right" :size="12" />
                    </a>
                    <span v-if="copies[v.id] && !onYouTube(v) && !failedCopy(v)" class="mr-1.5 whitespace-nowrap">· {{ copyText(v) }}</span>
                    <ThumbnailMark v-if="marks.has(v.id)" :class="quietId !== v.id && 'pointer-events-auto'" :change="marks.get(v.id)!" @open="resultFor = marks.get(v.id)!" />
                  </p>
                  <p v-if="failedCopy(v) && !planned(v)" class="mt-0.5 text-cap text-bad">YouTube upload failed. <button type="button" class="pointer-events-auto relative font-medium underline max-md:after:absolute max-md:after:-inset-x-2 max-md:after:-inset-y-3.5 max-md:after:content-['']" aria-haspopup="dialog" @click="toYouTube(v)">See why</button></p>
                  <!-- Beside the play button there is no room for it on phones once Post now is there. -->
                  <p v-if="v.playable === false" class="tnum mt-0.5 text-cap text-fg-2">{{ about(v) }}</p>
                  <p v-else-if="hasAction(v)" class="tnum mt-0.5 text-cap text-fg-2 md:hidden">{{ about(v) }}</p>
                  <p v-if="refused[v.id] || pinFailed[v.id]" role="alert" class="mt-0.5 text-cap text-bad [overflow-wrap:anywhere]">{{ refused[v.id] || pinFailed[v.id] }}</p>
                  <p v-if="done === v.id" class="mt-0.5 text-cap text-ok" role="status">Thumbnail updated</p>
                </template>
              </template>
              <template v-if="hasAction(v)" #action>
                <p v-if="posting === v.id" class="ml-auto flex h-8 items-center gap-2 max-md:h-11" role="status">
                  <span class="spinner" aria-hidden="true" /> Posting<span class="max-md:sr-only"> to Facebook</span>…
                </p>
                <button v-else type="button" class="btn btn-secondary ml-auto h-8 text-small max-md:h-11 max-md:flex-1" :disabled="!!posting" @click="askPost(planned(v)!)">
                  {{ refused[v.id] ? "Try again" : "Post now" }}
                </button>
              </template>
            </VideoPlayer>
            <div class="pointer-events-none absolute top-2 left-2 flex max-w-[calc(100%-3.5rem)] flex-wrap gap-1.5 transition-opacity duration-200 motion-reduce:transition-none max-md:max-w-[calc(100%-4rem)]" :class="quietId === v.id && 'opacity-0'">
              <span v-if="planned(v)" class="scheduled-tag"><Icon name="clock" :size="14" /> Scheduled</span>
              <p v-else-if="counts(v)" class="tnum flex h-8 items-center gap-2.5 rounded-md border border-line-strong bg-app/85 px-2 text-cap text-fg max-md:h-7 max-md:gap-2 max-md:px-1.5">
                <span v-for="c in counts(v)" :key="c.unit" class="pointer-events-auto inline-flex items-center gap-1" :title="`${c.value.toLocaleString()} ${c.unit}`">
                  <Icon :name="c.icon" :size="14" /> {{ compact(c.value) }}<span class="sr-only"> {{ c.unit }}</span>
                </span>
              </p>
              <YouTubeMark v-if="onYouTube(v)" chip :class="quietId !== v.id && 'pointer-events-auto'" :url="copies[v.id]!.url!" :label="label(v)" />
            </div>
          </div>

          <div
            data-video-menu
            class="absolute top-2 right-2 transition-opacity duration-200 motion-reduce:transition-none"
            :class="quietId === v.id && menuFor !== v.id && 'opacity-0 hover:opacity-100 has-focus-visible:opacity-100'"
          >
            <button
              type="button"
              class="grid size-8 place-items-center rounded-md border border-line-strong bg-app/85 text-fg transition-colors hover:bg-hover max-md:size-10"
              :class="menuFor === v.id && 'bg-hover!'"
              aria-haspopup="menu"
              :data-video-focus="v.id"
              :aria-expanded="menuFor === v.id"
              :aria-label="`Options for ${label(v)}`"
              @click="toggleMenu(v, $event)"
            >
              <Icon name="menu" />
            </button>
            <Transition
              enter-from-class="-translate-y-1 opacity-0"
              leave-to-class="opacity-0"
              enter-active-class="transition duration-150 ease-out-expo"
              leave-active-class="transition-opacity duration-100"
            >
              <div
                v-if="menuFor === v.id"
                :ref="setMenu"
                role="menu"
                aria-label="Video options"
                class="absolute top-full right-0 mt-1 w-48 rounded-md border border-line-strong bg-raised p-1 shadow-[0_10px_28px_rgb(0_0_0/0.5)]"
                @keydown="onMenuKey"
              >
                <!-- Only what is published can be pinned; a scheduled movie already comes before the rest. -->
                <div v-if="!planned(v)" role="presentation" class="mb-1 border-b border-line pb-1">
                  <button
                    type="button"
                    role="menuitem"
                    class="flex h-8 w-full items-center gap-2 rounded-sm px-2.5 text-left text-small text-fg hover:bg-hover focus-visible:bg-hover focus-visible:outline-none max-md:h-[44px] max-md:text-body"
                    @click="pick(v, 'pin')"
                  >
                    <Icon :name="pinnedIds.has(v.id) ? 'unpin' : 'pin'" class="text-fg-2" /> {{ pinnedIds.has(v.id) ? "Unpin" : "Pin to top" }}
                  </button>
                  <button
                    v-if="offersYouTube(v)"
                    type="button"
                    role="menuitem"
                    aria-haspopup="dialog"
                    class="flex h-8 w-full items-center gap-2 rounded-sm px-2.5 text-left text-small text-fg hover:bg-hover focus-visible:bg-hover focus-visible:outline-none max-md:h-[44px] max-md:text-body"
                    @click="pick(v, 'youtube')"
                  >
                    <Icon name="send" class="text-fg-2" /> Post to YouTube
                  </button>
                </div>
                <button
                  v-for="a in ACTIONS"
                  :key="a.mode"
                  type="button"
                  role="menuitem"
                  class="flex h-8 w-full items-center gap-2 rounded-sm px-2.5 text-left text-small text-fg hover:bg-hover focus-visible:bg-hover focus-visible:outline-none max-md:h-[44px] max-md:text-body"
                  @click="pick(v, a.mode)"
                >
                  <Icon :name="a.icon" class="text-fg-2" /> {{ a.label }}
                </button>
              </div>
            </Transition>
          </div>
        </article>
        </template>
      </div>
    </div>

    <!-- Searching further back, or done with nothing found. -->
    <VideosSkeleton v-else-if="olderSkeleton" :layout="layout" :reels="type === 'reels'" />
    <template v-else-if="searching">
      <EmptyState v-if="!looking && (!error || moreFailed) && !loading && (!all || postsLoaded)" graphic="no-match" :title="noMatch.title" :text="noMatch.text">
        <button v-if="noMatch.action" type="button" class="btn btn-secondary max-md:h-[44px]" data-search-on @click="searchOn">{{ noMatch.action }}</button>
        <button v-else type="button" class="btn btn-secondary max-md:h-[44px]" data-search-on @click="emit('clear')">Clear search</button>
      </EmptyState>
    </template>
    <!-- Under "All" the photos may still be on their way, so "nothing" waits for them. -->
    <template v-else-if="!error && !loading && (type !== 'all' || postsLoaded)">
      <EmptyState v-if="type === 'all'" graphic="movies" title="Nothing published yet" text="Movies, Reels and photos appear here once they’re live on this Page." />
      <EmptyState v-else graphic="no-match" :title="`No ${type === 'reels' ? 'Reels' : 'videos'} on this Page yet`">
        <RouterLink :to="{ name: 'videos' }" class="btn btn-secondary max-md:h-11">Show all</RouterLink>
      </EmptyState>
    </template>

    <!-- Scheduled movies don't wait for Facebook's list: it loads below them. -->
    <VideosSkeleton v-if="skeleton && scheduled.length" class="mt-4" :layout="layout" :reels="type === 'reels'" />

    <StatusBar v-if="searching && !freshLoading && (looking || items.length)">
      <span v-if="looking" class="spinner" aria-hidden="true" />
      <p tabindex="-1" data-search-said class="tnum min-w-0 flex-1 truncate text-fg-2 outline-none" :class="{ 'text-bad': searchFailed }">
        <template v-if="searchFailed">{{ searchFailed }}</template>
        <template v-else><span class="max-md:hidden">{{ searchText }}</span><span class="md:hidden">{{ searchTextShort }}</span></template>
      </p>
      <button v-if="looking || hasOlder" type="button" class="-my-1 h-7 shrink-0 rounded-sm px-2 font-medium text-fg hover:bg-hover max-md:-my-2.5 max-md:-mr-2 max-md:h-[44px]" data-search-on @click="searchOn">
        {{ looking ? "Stop" : searchFailed ? "Try again" : "Search older" }}
      </button>
    </StatusBar>
    <!-- Not under the placeholders: they are shorter than the list, so its end would seem near. -->
    <div v-if="hasMore && !searching && !freshLoading && !skeleton" ref="endRow" class="mt-4 flex min-h-[44px] flex-wrap items-center justify-center gap-x-3 gap-y-2 text-small text-fg-2">
      <template v-if="loading"><span class="spinner" aria-hidden="true" /> Loading more…</template>
      <template v-else-if="error">
        <p v-if="moreFailed" role="alert" class="text-bad">{{ error }}</p>
        <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="load(true)">{{ moreFailed ? "Try again" : "Load more" }}</button>
      </template>
    </div>
  </template>
  <VideoDialog
    v-if="dialogFor && page"
    :key="dialogFor.id"
    :page-id="page.id"
    :video-id="dialogFor.id"
    :label="label(dialogFor)"
    :length-sec="dialogFor.lengthSec"
    :thumbnail="dialogFor.thumbnail"
    :tall="dialogFor.kind === 'reel'"
    :start-at="dialogStart"
    @close="dialogFor = null"
  />

  <input ref="imageInput" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" @change="imageChosen" />
  <ThumbnailMaker
    v-if="making && page"
    ref="maker"
    :key="making.id"
    v-model:open="makerOpen"
    :video-src="making.playable === false ? null : api.videoFile(page.id, making.id)"
    :video-size="makerSize"
    measure
    :format="making.kind"
    :title="makerTitle"
    :page="page"
    :subtitle="label(making)"
    :note="making.kind === 'reel' ? REEL_NOTE : undefined"
    :tip="tip"
    :saving="makerSaving"
    :error="makerError"
    use-label="Use on Facebook"
    saving-label="Sending to Facebook…"
    other="Facebook's frames"
    @use="saveMade"
    @other="facebookFrames"
  />

  <Drawer
    :open="!!open"
    :locked="busy === 'applying'"
    :title="shown ? DRAWER_TITLE[shown.mode] : ''"
    :subtitle="shown ? label(shown.video) : undefined"
    @close="close"
  >
    <template v-if="shown">
      <p v-if="panelError" role="alert" class="notice notice-bad mb-3">
        {{ panelError }}
      </p>
      <p v-if="tip" class="mb-3 text-small text-fg-2">{{ tip }}</p>
      <p v-if="shown.video.kind === 'reel'" class="mb-3 text-cap text-fg-3">
        {{ REEL_NOTE }}
      </p>

      <!-- Frames -->
      <template v-if="shown.mode === 'frames'">
        <SkeletonRegion v-if="busy === 'loading'" label="Loading Facebook's frames…">
          <div class="grid grid-cols-2 gap-2"><span v-for="i in 6" :key="i" class="bone aspect-video rounded-md" /></div>
        </SkeletonRegion>
        <p v-else-if="!frames.length && !panelError" class="text-small text-fg-3">Facebook has no frames for this video yet.</p>
        <div v-else role="radiogroup" aria-label="Frames" class="grid grid-cols-2 gap-2">
          <button
            v-for="f in frames"
            :key="f.id"
            role="radio"
            :aria-checked="chosen === f.id"
            class="relative overflow-hidden rounded-md border-2 bg-black"
            :class="chosen === f.id ? 'border-accent' : 'border-transparent hover:border-line-strong'"
            @click="chosen = f.id"
          >
            <img :src="f.uri" alt="Video frame" class="aspect-video w-full object-contain" loading="lazy" />
            <span v-if="f.isPreferred" class="absolute top-1 left-1 rounded bg-raised/90 px-1.5 text-cap text-fg-2">Current</span>
          </button>
        </div>
      </template>

      <!-- Artwork -->
      <template v-else>
        <div class="flex flex-col gap-5">
          <ModelPicker
            v-model="imageModel"
            v-model:default="defaultModel"
            v-model:aspect="aspect"
            :kind="shown.video.kind"
            :ratings="ratings"
            :disabled="busy === 'generating'"
            :generate-label="`${artworks.length ? 'Generate another' : 'Generate'} with ${currentModel.label}`"
            :generating="busy === 'generating'"
            :can-generate="!busy && !!currentModel.id"
            @generate="generate(shown!.video)"
            @stop="gen.stop()"
          />
          <ArtDirectionFields v-model:title="artTitle" v-model:instructions="artNotes" />
          <div class="w-full">
            <div
              class="relative grid place-items-center overflow-hidden rounded-md bg-black"
              :class="FRAME[busy === 'generating' || !chosenArtwork ? aspect : (chosenArtwork.aspect ?? kindAspect(shown.video.kind))]"
            >
              <canvas
                v-if="chosenArtwork"
                :ref="setCanvas"
                role="img"
                :aria-label="chosenArtwork.lettered && chosenArtwork.title ? `Generated artwork titled ${chosenArtwork.title}` : 'Generated artwork'"
                class="h-auto max-h-full w-auto max-w-full"
              />
              <span v-else class="px-6 text-center text-small text-fg-3">
                AI writes a cinematic art prompt from the title and description, then {{ currentModel.label }} paints it with the title lettered in.
              </span>
              <Transition
                enter-from-class="opacity-0"
                leave-to-class="opacity-0"
                enter-active-class="transition-opacity duration-300 motion-reduce:transition-none"
                leave-active-class="transition-opacity duration-500 motion-reduce:transition-none"
              >
                <GeneratingTiles
                  v-if="busy === 'generating' || revealing"
                  :vertical="aspect !== '16:9'"
                  :src="tileSrc"
                  :revealing="revealing"
                  :steps="['Reading the movie…', 'Writing the art prompt…', `Painting with ${currentModel.label}…`]"
                />
              </Transition>
              <Transition
                enter-from-class="opacity-0"
                leave-to-class="opacity-0"
                enter-active-class="transition-opacity duration-200 motion-reduce:transition-none"
                leave-active-class="transition-opacity duration-300 motion-reduce:transition-none"
              >
                <div v-if="gen.stoppedNote.value" role="status" class="pointer-events-none absolute inset-x-0 bottom-3 grid place-items-center px-3">
                  <span class="flex items-center gap-2 rounded-full bg-app/90 px-3 py-1.5 text-small font-medium text-fg">
                    <span class="size-2 rounded-full bg-fg-3" aria-hidden="true" />
                    Stopped · nothing saved
                  </span>
                </div>
              </Transition>
            </div>
            <p v-if="gen.stoppedNote.value" class="mt-2 text-cap text-fg-3">
              If the model had already started painting, its provider may still bill that image.
            </p>
            <details v-if="chosenArtwork" class="mt-2 text-cap text-fg-3">
              <summary class="cursor-pointer hover:text-fg">Prompt</summary>
              <p class="mt-1 leading-relaxed">{{ chosenArtwork.prompt }}</p>
            </details>
            <p v-if="chosenArtwork" class="tnum mt-1 text-cap text-fg-3">
              {{ usageLine(chosenArtwork) }}
            </p>
            <div v-if="chosenArtwork" class="mt-2 flex items-center gap-2">
              <span class="text-small text-fg-2">Rate this draft</span>
              <StarRating
                :model-value="chosenArtwork.rating"
                :label="`Rate this ${modelById(chosenArtwork.model)?.label ?? ''} draft`"
                :disabled="ratingBusy"
                @update:model-value="rate(chosenArtwork!, $event)"
              />
              <span class="text-cap text-fg-3">Helps compare models</span>
            </div>
          </div>

          <div v-if="artworks.length">
            <p class="label mb-1.5">
              Your drafts
              <span class="tnum text-fg-3">({{ artworks.length }})</span>
            </p>
            <ul class="flex flex-wrap gap-2">
              <li v-for="a in artworks" :key="a.id" class="group relative">
                <button
                  class="relative block h-16 w-24 overflow-hidden rounded border-2 bg-black"
                  :class="chosen === a.id ? 'border-accent' : 'border-transparent hover:border-line-strong'"
                  :aria-pressed="chosen === a.id"
                  :aria-label="draftLabel(a)"
                  v-bind="draftHover.bind(a)"
                  @click="chosen = a.id"
                >
                  <img :src="artworkUrl(a.id)" alt="" class="size-full object-cover" loading="lazy" />
                  <span v-if="a.appliedAt" class="absolute top-0.5 left-0.5 rounded bg-raised/90 px-1 text-[10px] text-fg-2">Used</span>
                  <span v-if="a.rating" class="tnum absolute bottom-0.5 left-0.5 rounded bg-raised/90 px-1 text-[10px] text-fg-2"
                    ><span class="text-[#f5b942]">★</span> {{ a.rating }}</span
                  >
                </button>
                <button
                  type="button"
                  class="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full border border-line-strong bg-raised text-fg-2 shadow transition-opacity hover:bg-hover hover:text-fg focus-visible:opacity-100 disabled:opacity-50 sm:opacity-0 sm:group-hover:opacity-100"
                  :aria-label="`Delete ${modelById(a.model)?.label ?? ''} draft from ${day(a.createdAt)}`"
                  :disabled="deleting === a.id || !!busy"
                  @click="removeDraft(a)"
                >
                  <Icon name="x" :size="12" />
                </button>
              </li>
            </ul>
            <DraftHoverCard
              :artwork="draftHover.artwork.value"
              :anchor="draftHover.anchor.value"
              :open="draftHover.open.value"
              :src="(a: Artwork) => artworkUrl(a.id)"
            />
          </div>
        </div>
      </template>
    </template>
    <template v-if="shown" #footer>
      <button
        v-if="shown.mode === 'frames' || artworks.length"
        class="btn btn-primary h-8 text-small"
        :disabled="!chosen || !!busy"
        @click="apply(shown.video)"
      >
        <Icon name="check" />
        {{ busy === "applying" ? "Sending to Facebook…" : "Use on Facebook" }}
      </button>
      <button class="btn btn-ghost h-8 text-small" :disabled="busy === 'applying'" @click="close">Cancel</button>
    </template>
  </Drawer>

  <Drawer v-if="sheetFor" :open="sheetOpen" :title="label(sheetFor)" :subtitle="about(sheetFor)" @close="sheetOpen = false">
    <ul class="-mx-5 -my-2">
      <template v-if="!planned(sheetFor)">
        <li>
          <button type="button" class="flex h-[52px] w-full items-center gap-3 px-5 text-left text-body text-fg active:bg-hover" @click="pickFromSheet('pin')">
            <Icon :name="pinnedIds.has(sheetFor.id) ? 'unpin' : 'pin'" :size="20" class="text-fg-2" /> {{ pinnedIds.has(sheetFor.id) ? "Unpin" : "Pin to top" }}
          </button>
        </li>
        <li v-if="offersYouTube(sheetFor)">
          <button type="button" class="flex h-[52px] w-full items-center gap-3 px-5 text-left text-body text-fg active:bg-hover" aria-haspopup="dialog" @click="pickFromSheet('youtube')">
            <Icon name="send" :size="20" class="text-fg-2" /> Post to YouTube
          </button>
        </li>
        <li role="separator" class="my-2 border-t border-line" />
      </template>
      <li v-for="a in ACTIONS" :key="a.mode">
        <button type="button" class="flex h-[52px] w-full items-center gap-3 px-5 text-left text-body text-fg active:bg-hover" @click="pickFromSheet(a.mode)">
          <Icon :name="a.icon" :size="20" class="text-fg-2" /> {{ a.label }}
        </button>
      </li>
    </ul>
  </Drawer>
  <PostToYouTubeDrawer v-if="youtubeFor && page" :open="youtubeOpen" :video="{ pageId: page.id, videoId: youtubeFor.id }" :info="youtubeInfo" @close="youtubeOpen = false" @changed="loadCopies" />
  <ThumbnailResultDrawer :change="resultFor" @close="resultFor = null" @put-back="putBack" />

  <p class="sr-only" role="status">{{ announce }}</p>
  <Modal :open="askOpen" :title="asking ? `Post “${label(asking)}” now?` : ''" width="440px" @close="askOpen = false">
    <template #default="{ titleId }">
      <div v-if="asking" class="p-5">
        <h2 :id="titleId" class="text-section font-semibold [overflow-wrap:anywhere]">Post “{{ label(asking) }}” now?</h2>
        <p class="mt-2 text-small text-fg-2">It goes live on {{ page?.name ?? "this Page" }} right away instead of {{ goesLive(asking, false) }}.</p>
        <div class="mt-5 flex justify-end gap-2 max-md:[&>button]:h-11 max-md:[&>button]:flex-1">
          <button type="button" class="btn btn-secondary" data-autofocus @click="askOpen = false">Cancel</button>
          <button type="button" class="btn btn-primary" @click="postNow">Post now</button>
        </div>
      </div>
    </template>
  </Modal>
  </div>
</template>

<style scoped>
/* The photo card's foot: the same gradient as the video card's (VideoPlayer, .cover-strip). */
.card-foot {
  padding-top: 56px;
  background: linear-gradient(to top, rgb(0 0 0 / 0.92), rgb(0 0 0 / 0.82) 40%, rgb(0 0 0 / 0.68) 65%, transparent);
}
</style>
