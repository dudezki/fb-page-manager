<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";
import { aiImageUrl, api, mediaUrl, type Batch, type PhotoPostListItem } from "../../api";
import type { EmptyGraphicName } from "../EmptyGraphic.vue";
import EmptyState from "../EmptyState.vue";
import Icon from "../Icon.vue";
import InstagramIcon from "../InstagramIcon.vue";
import NoPage from "../NoPage.vue";
import ModelLogo from "../ModelLogo.vue";
import MatchLine from "./MatchLine.vue";
import PostAnswer from "./PostAnswer.vue";
import PostGroup from "./PostGroup.vue";
import StatusBar from "../StatusBar.vue";
import StatusBadge from "../StatusBadge.vue";
import UploadsSkeleton from "../skeletons/UploadsSkeleton.vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { ago, bytes, duration, usd, when, whenShort } from "../../format";
import { batchIn, postIn, type ContentStatus, type ContentType } from "../../lib/content";
import { plannedPage, type PlannedPost } from "../../lib/instagramApi";
import { modelById } from "../../lib/imageModels";
import { excerpt, matches, movieText, postText, wordsOf } from "../../lib/search";
import { PLACE_NAME, type MovieState, type Place } from "../../lib/todoApi";
import { useAppStore } from "../../stores/app";
import { list, useTodoStore } from "../../stores/todo";

/**
 * One tab of the Content page as a single list: the selected Page's movies and, unless only movies are asked for,
 * its photo posts. The page draws the heading, tabs and filters and loads the photo posts; movies come from the store.
 * Desktop is one line per item and the row is the link; phones get stacked cards.
 * To do, for the super admin, is checked against Facebook, YouTube and Instagram: a movie that is out everywhere it can
 * go is left out, and each row ends in its Post buttons (Figma 110).
 */
const props = defineProps<{ status: ContentStatus; type: ContentType; posts: PhotoPostListItem[]; /** Videos waiting for their time on Instagram, narrowed like the posts. */ instagram: PlannedPost[]; postsLoaded: boolean; /** What the page is searched for. The posts are already narrowed to it. */ query: string }>();
const emit = defineEmits<{ deleted: [id: string]; error: [message: string]; clear: [] }>();

const store = useAppStore();
const loading = computed(() => !store.batchesLoaded || (props.type === "all" && store.isOwner && !props.postsLoaded));
const skeleton = useSkeleton(loading);

// ---- To do, checked against the platforms (Figma 110) -----------------------------------------------------------
const todo = useTodoStore();
/** Posting is the super admin's (role table in DEPLOY.md), and needs a Page. */
const posting = computed(() => props.status === "todo" && store.isOwner && !!store.selectedPage);
watch(
  () => (posting.value ? store.selectedPage!.id : null),
  (id) => void todo.load(id),
  { immediate: true },
);
const stateOf = (b: Batch): MovieState | null => (posting.value && b.pageId ? todo.of(b) : null);
/** The answer that is open: which movie, which button, and where it hangs. */
const asked = ref<{ movie: Batch; target: Place | "all"; anchor: HTMLElement } | null>(null);
function ask(movie: Batch, target: Place | "all", anchor: HTMLElement) {
  const again = asked.value?.movie.id === movie.id && asked.value.target === target;
  asked.value = again ? null : { movie, target, anchor };
}
/** An "Already there" button opens the post; one a person tied by hand opens its answer, where that can be undone. */
function press(b: Batch, target: Place | "all", anchor: HTMLElement) {
  const there = target === "all" ? null : stateOf(b)?.places.find((p) => p.place === target && p.mark === "done" && !p.linked);
  if (there?.url) window.open(there.url, "_blank", "noopener");
  else ask(b, target, anchor);
}
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
/** What stands out about a movie in To do, in the place of its size. The first that applies. */
function note(b: Batch): { text: string; cls: string; title?: string } | null {
  if (b.status === "failed") return { text: "Failed", cls: "text-bad", title: b.error ?? undefined };
  const s = stateOf(b);
  if (!s) return null;
  const at = (mark: string) => s.places.filter((p) => p.mark === mark);
  const names = (ps: typeof s.places) => list(ps.map((p) => PLACE_NAME[p.place]));
  const failed = s.places.filter((p) => p.failed);
  if (failed.length) return { text: `Failed on ${names(failed)}`, cls: "text-bad" };
  if (at("sending").length) return { text: `Sending to ${names(at("sending"))}`, cls: "text-fg-2" };
  if (at("maybe").length) return { text: `Looks posted on ${names(at("maybe"))}`, cls: "text-warn" };
  const later = at("later")[0];
  if (later) return { text: `On ${PLACE_NAME[later.place]} ${whenShort(later.at!)}`, cls: "text-fg-2" };
  const done = at("done");
  if (done.length) return { text: done.length === 1 && done[0]!.at ? `On ${names(done)} since ${day(done[0]!.at)}` : `On ${names(done)}`, cls: "text-fg-2" };
  return s.note ? { text: s.note, cls: "text-fg-2" } : null;
}

type Row = { id: string; at: string } & ({ kind: "movie"; b: Batch } | { kind: "photo"; p: PhotoPostListItem } | { kind: "instagram"; g: PlannedPost });

/** When a movie went live. Facebook's own time isn't stored: the scheduled time, else when it was handed over. */
const liveAt = (b: Batch) => b.scheduledFor ?? b.submittedAt ?? b.updatedAt;

const words = computed(() => wordsOf(props.query));
const rows = computed<Row[]>(() => {
  const s = props.status;
  const movies = store.pageBatches
    .filter(batchIn(s))
    .filter((b) => !(posting.value && todo.hides(b)))
    .filter((b) => matches(words.value, b.title, movieText(b)))
    .map((b): Row => ({ kind: "movie", id: b.id, b, at: s === "todo" ? b.createdAt : s === "scheduled" ? (b.scheduledFor ?? "") : liveAt(b) }));
  const photos =
    props.type === "movies"
      ? []
      : props.posts
          .filter(postIn(s))
          .map((p): Row => ({ kind: "photo", id: p.id, p, at: s === "todo" ? p.updatedAt : s === "scheduled" ? (p.scheduledFor ?? "") : (p.postedAt ?? p.updatedAt) }));
  // ISO times sort as text. Scheduled: soonest first; otherwise newest first.
  const reels = props.instagram.map((g): Row => ({ kind: "instagram", id: g.id, g, at: g.publishAt }));
  return [...movies, ...photos, ...reels].sort((a, b) => (s === "scheduled" ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at)));
});

/** The time column's heading names what the time is; To do mixes uploads and edits. */
const whenLabel = computed(() => {
  if (props.status === "scheduled") return "Goes live";
  if (props.status === "published") return "Posted";
  const movies = rows.value.some((r) => r.kind === "movie");
  const photos = rows.value.some((r) => r.kind === "photo");
  return movies && photos ? "Uploaded or edited" : photos ? "Edited" : "Uploaded";
});
const time = (r: Row) => (props.status === "todo" ? ago(r.at) : when(r.at || null));

// ---- Movies ----------------------------------------------------------------------------------------------------
const thumbShape = (b: Batch) => (b.format === "reel" ? "w-[27px]" : "w-[85px]");
const phoneThumb = (b: Batch) => (b.format === "reel" ? "h-24 w-[54px]" : "h-[54px] w-24");
const hasVideo = (b: Batch) => Boolean(b.videoPath || b.videoRemovedAt);
const needsFix = (b: Batch) => b.issues.some((i) => i.level === "error");
const movieType = (b: Batch) => `${b.format === "reel" ? "Reel" : "Video"}${hasVideo(b) && b.durationSec !== null ? ` · ${duration(b.durationSec)}` : ""}`;
/** The one line a phone card has room for: what blocks the movie, or else when it goes or went live. */
function phoneNote(b: Batch): { text: string; cls: string; alert?: boolean } {
  if (!hasVideo(b)) return { text: "Video not uploaded", cls: "text-bad", alert: true };
  if (needsFix(b)) return { text: "Needs a fix", cls: "text-bad", alert: true };
  const n = posting.value ? note(b) : null;
  if (n) return { ...n, alert: n.cls !== "text-fg-2" };
  if (!b.thumbPath && !b.videoRemovedAt) return { text: "No thumbnail", cls: "text-warn", alert: true };
  if (props.status === "scheduled" || b.status === "scheduled") return { text: when(b.scheduledFor), cls: "text-fg-2" };
  return { text: `${b.pageId ? "" : "No Page yet · "}${ago(b.createdAt)}`, cls: "text-fg-3" };
}

// ---- Videos with a time of their own on Instagram ---------------------------------------------------------------------
const reelType = (g: PlannedPost) => `Reel${g.video.durationSec !== null ? ` · ${duration(g.video.durationSec)}` : ""}`;
const alsoOn = (g: PlannedPost) => (g.video.facebook ? { posted: "Already on Facebook", scheduled: "Also scheduled for Facebook" }[g.video.facebook] : "Instagram only");
/** What keeps it from going up at its time, in the mark's place. */
const HELD = { reconnect: "Reconnect the Page", off: "Switched off", limit: "Daily limit reached" } as const;

// ---- Photos ----------------------------------------------------------------------------------------------------
/** The post's one line: the caption, else what the photo shows, else that it's empty. */
const line = (p: PhotoPostListItem) => (p.caption.trim() || p.prompt.trim() || "Empty draft").split("\n")[0]!;
const hasText = (p: PhotoPostListItem) => Boolean(p.caption.trim() || p.prompt.trim());
const modelLabel = (p: PhotoPostListItem) => (p.summary.model ? (modelById(p.summary.model)?.label ?? p.summary.model) : null);
const provider = (p: PhotoPostListItem) => (p.summary.model ? (modelById(p.summary.model)?.provider ?? p.summary.model.split("/")[0] ?? "") : "");
const cost = (p: PhotoPostListItem) => (p.summary.costUsd === null ? null : usd(p.summary.costUsd));
const photoTime = (p: PhotoPostListItem) => (p.status === "posted" ? when(p.postedAt) : p.status === "scheduled" ? when(p.scheduledFor) : `Edited ${ago(p.updatedAt)}`);
const phoneLine = (p: PhotoPostListItem) => [p.kind === "text" ? "Text" : "Photo", modelLabel(p) ?? (p.summary.uploaded ? "Uploaded" : null), cost(p), photoTime(p)].filter(Boolean).join(" · ");

async function remove(p: PhotoPostListItem) {
  if (!confirm("Delete this draft and its images? This can't be undone.")) return;
  try {
    await api.deleteDraft(p.id);
    emit("deleted", p.id);
  } catch (e) {
    emit("error", e instanceof Error ? e.message : String(e));
  }
}

/** The title doesn't show why a movie was found, so its text does. */
const foundIn = (r: Row) => r.kind === "movie" && excerpt(words.value, r.b.title, movieText(r.b)) !== null;

/** Item, Type, Details, When, Status, row actions; To do with its Post buttons has those in the place of the last two. UploadsSkeleton uses the same columns. */
const COLS = computed(() => `grid items-center gap-x-4 ${posting.value ? "grid-cols-[minmax(0,1fr)_96px_192px_96px_164px]" : "grid-cols-[minmax(0,1fr)_104px_184px_156px_104px_32px]"}`);
/** Row actions sit above the row's link; on desktop they show on hover or keyboard focus. */
const ACTION =
  "relative z-10 grid size-8 place-items-center rounded text-fg-3 hover:bg-hover focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100 [@media(hover:none)]:!opacity-100";

// ---- Nothing to list (Figma 76) --------------------------------------------------------------------------------
type Empty = { graphic: EmptyGraphicName; title: string; text?: string; action?: string; to?: RouteLocationRaw };
const empty = computed<Empty>(() => {
  const s = props.status;
  // Only movies are asked for, and there are photo posts: the filter hides them.
  if (store.isOwner && props.type === "movies") {
    return {
      graphic: "no-match",
      title: { todo: "No movies to do", scheduled: "No movies scheduled", published: "No movies published" }[s],
      action: "Show all",
      to: { name: s === "scheduled" ? "content-scheduled" : "batches" },
    };
  }
  const total = (x: ContentStatus) => store.pageBatches.filter(batchIn(x)).length + (store.isOwner ? props.posts.filter(postIn(x)).length : 0) + (x === "scheduled" ? props.instagram.length : 0);
  if (s === "scheduled") {
    const what = store.isOwner ? "Give a movie or photo post a time and it waits here until it goes live." : "Movies wait here once they have a time, until they go live.";
    return { graphic: "calendar", title: "Nothing scheduled", text: what, action: "Open calendar", to: { name: "calendar" } };
  }
  if (s === "published") return { graphic: "movies", title: "Nothing published yet", text: "Movies appear here once they’re live on this Page." };

  const next = store.isOwner ? "New uploads and drafts show up here." : "New uploads show up here.";
  const planned = total("scheduled");
  if (planned) {
    const noun = store.isOwner ? "post" : "movie";
    return {
      graphic: "done",
      title: "You’re all caught up",
      text: `${planned} ${planned === 1 ? `${noun} is` : `${noun}s are`} scheduled. ${next}`,
      action: "See scheduled",
      to: { name: "content-scheduled" },
    };
  }
  const upload = { action: "Upload a movie", to: { name: "new-batch" } };
  if (total("published")) return { graphic: "done", title: "You’re all caught up", text: next, ...upload };
  return {
    graphic: "movies",
    title: "Nothing to do yet",
    text: store.isOwner ? "Uploads and drafts wait here until you schedule or post them." : "Your uploads wait here until the super admin posts them.",
    ...upload,
  };
});
</script>

<template>
  <UploadsSkeleton v-if="skeleton" :post="posting" />

  <template v-else-if="!loading && rows.length">
    <!-- Desktop: plain lines. The Item column takes what's left and long titles truncate instead of widening the page. -->
    <div class="fade-in overflow-x-auto max-md:hidden">
      <div :class="posting ? 'min-w-[760px]' : 'min-w-[820px]'">
        <div :class="COLS" class="border-b border-line py-2.5 text-cap font-medium text-fg-3" aria-hidden="true">
          <span>{{ type === "movies" ? "Movie" : "Item" }}</span><span>Type</span><span>Details</span><span>{{ whenLabel }}</span><template v-if="posting"><span class="text-right">Post</span></template><template v-else><span>Status</span><span /></template>
        </div>
        <ul class="divide-y divide-line border-b border-line">
          <li v-for="r in rows" :key="`${r.kind}-${r.id}`" :class="COLS" class="group relative py-3 hover:bg-raised/60">
            <template v-if="r.kind === 'movie'">
              <div class="flex min-w-0 items-center gap-3">
                <!-- Shaped like the post itself, so a 16:9 video's thumbnail isn't cropped to a sliver. -->
                <img v-if="r.b.thumbPath" :src="mediaUrl(r.b, 'thumbnail')" alt="" class="h-12 shrink-0 rounded-sm bg-black object-cover" :class="thumbShape(r.b)" loading="lazy" />
                <span v-else class="grid h-12 shrink-0 place-items-center rounded-sm bg-raised text-fg-3" :class="thumbShape(r.b)"><Icon name="image" /></span>
                <div class="min-w-0 flex-1">
                  <!-- The row is the link; the stretched pseudo-element makes the whole row clickable. -->
                  <RouterLink :to="{ name: 'batch', params: { id: r.b.id } }" class="block truncate text-body font-medium text-fg after:absolute after:inset-0" :title="r.b.title">{{ r.b.title }}</RouterLink>
                  <MatchLine v-if="foundIn(r)" :query="query" :title="r.b.title" :text="movieText(r.b)" />
                  <p v-else class="truncate text-cap text-fg-3">by {{ r.b.uploadedByName ?? "unknown" }}<template v-if="!r.b.pageId"> · No Page yet</template></p>
                </div>
              </div>
              <span class="tnum truncate text-small text-fg-2">{{ movieType(r.b) }}</span>
              <!-- Once Facebook has the video the app deletes its stored copy on purpose; that is the expected end state, not a missing file. -->
              <p class="tnum truncate text-small text-fg-2" :title="r.b.videoRemovedAt ? `On Facebook. The stored copy was deleted ${when(r.b.videoRemovedAt)} to save storage.` : undefined">
                <!-- What needs attention takes the place of the size, so the column never cuts it off. -->
                <span v-if="!hasVideo(r.b)" class="text-bad">Video not uploaded</span>
                <span v-else-if="needsFix(r.b) && posting" class="text-bad">Needs a fix</span>
                <span v-else-if="posting && note(r.b)" :class="note(r.b)!.cls" :title="note(r.b)!.title ?? note(r.b)!.text">{{ note(r.b)!.text }}</span>
                <template v-else-if="r.b.videoRemovedAt">
                  {{ bytes(r.b.videoBytes) }} · <span class="inline-flex items-center gap-1 text-ok"><Icon name="check" :size="12" /> On Facebook</span><span class="sr-only">; stored copy deleted to save storage</span>
                </template>
                <template v-else-if="needsFix(r.b) || !r.b.thumbPath">
                  <span v-if="needsFix(r.b)" class="text-bad">Needs a fix</span><template v-if="needsFix(r.b) && !r.b.thumbPath"> · </template><span v-if="!r.b.thumbPath" class="text-warn">No thumbnail</span>
                </template>
                <template v-else>{{ bytes(r.b.videoBytes) }}</template>
              </p>
              <span class="tnum truncate text-small text-fg-2">{{ time(r) }}</span>
              <span v-if="posting" class="flex justify-end">
                <PostGroup v-if="stateOf(r.b)?.places.length" :movie="r.b" :state="stateOf(r.b)!" :open="asked?.movie.id === r.b.id ? asked.target : null" @press="(t, el) => press(r.b, t, el)" />
              </span>
              <template v-else><span><StatusBadge :status="r.b.status" /></span><span /></template>
            </template>

            <template v-else-if="r.kind === 'instagram'">
              <div class="flex min-w-0 items-center gap-3">
                <img v-if="r.g.video.thumbnail" :src="r.g.video.thumbnail" alt="" class="h-12 shrink-0 rounded-sm bg-black object-cover" :class="r.g.video.format === 'video' ? 'w-[85px]' : 'w-[27px]'" loading="lazy" />
                <span v-else class="grid h-12 shrink-0 place-items-center rounded-sm bg-raised text-fg-3" :class="r.g.video.format === 'video' ? 'w-[85px]' : 'w-[27px]'"><Icon name="film" /></span>
                <div class="min-w-0 flex-1">
                  <RouterLink :to="plannedPage(r.g.video)" class="block truncate text-body font-medium text-fg after:absolute after:inset-0" :title="r.g.video.title">{{ r.g.video.title }}</RouterLink>
                  <p class="truncate text-cap text-fg-3">{{ alsoOn(r.g) }}</p>
                </div>
              </div>
              <span class="tnum truncate text-small text-fg-2">{{ reelType(r.g) }}</span>
              <span class="flex min-w-0 items-center gap-2 text-small"><InstagramIcon /><span class="truncate" :class="r.g.problem ? 'text-warn' : 'text-fg-2'"><span v-if="r.g.problem" class="sr-only">Instagram: </span>{{ r.g.problem ? HELD[r.g.problem] : "Instagram" }}</span></span>
              <span class="tnum truncate text-small text-fg-2">{{ time(r) }}</span>
              <span><StatusBadge status="scheduled" /></span>
              <span />
            </template>

            <template v-else>
              <div class="flex min-w-0 items-center gap-3">
                <img v-if="r.p.imageId" :src="aiImageUrl(r.p.imageId)" alt="" loading="lazy" class="size-10 shrink-0 rounded bg-black object-cover" />
                <span v-else class="grid size-10 shrink-0 place-items-center rounded bg-raised text-fg-3"><Icon name="image" :size="18" /></span>
                <div class="min-w-0 flex-1">
                  <RouterLink
                    :to="{ name: 'post', params: { id: r.p.id } }"
                    class="block truncate text-body after:absolute after:inset-0"
                    :class="hasText(r.p) ? 'text-fg' : 'text-fg-3'"
                    :title="line(r.p)"
                    >{{ line(r.p) }}</RouterLink
                  >
                  <MatchLine v-if="query" :query="query" :title="line(r.p)" :text="postText(r.p)" />
                </div>
              </div>
              <span class="truncate text-small text-fg-2">{{ r.p.kind === "text" ? "Text" : "Photo" }}</span>
              <span class="flex min-w-0 items-center gap-2 text-small">
                <template v-if="modelLabel(r.p)"><ModelLogo :provider="provider(r.p)" :size="18" /><span class="truncate text-fg-2">{{ modelLabel(r.p) }}</span></template>
                <span v-else-if="r.p.summary.uploaded" class="text-fg-3">Uploaded</span>
                <span v-if="cost(r.p)" class="tnum ml-auto font-medium text-fg"><span class="sr-only">AI cost </span>{{ cost(r.p) }}</span>
              </span>
              <span class="tnum truncate text-small text-fg-2">{{ time(r) }}</span>
              <span v-if="!posting" />
              <span class="flex justify-end">
                <a v-if="r.p.status === 'posted' && r.p.permalink" :href="r.p.permalink" target="_blank" rel="noopener" :class="ACTION" class="hover:text-fg" :aria-label="`View on Facebook: ${line(r.p)}`" title="View on Facebook"
                  ><Icon name="arrow-up-right" :size="16"
                /></a>
                <button v-else-if="r.p.status === 'draft'" type="button" :class="ACTION" class="hover:text-bad" :aria-label="`Delete draft: ${line(r.p)}`" title="Delete draft" @click="remove(r.p)">
                  <Icon name="x" :size="16" />
                </button>
              </span>
            </template>
          </li>
        </ul>
      </div>
    </div>

    <!-- Phones: one stacked card per item; the whole card opens it. -->
    <ul class="fade-in space-y-3 md:hidden">
      <li v-for="r in rows" :key="`${r.kind}-${r.id}`">
        <!-- A movie's card: the link stretches over the card, and in To do its Post button sits above it. -->
        <div v-if="r.kind === 'movie'" class="panel relative flex items-center gap-3 p-3 active:bg-raised">
          <img v-if="r.b.thumbPath" :src="mediaUrl(r.b, 'thumbnail')" alt="" class="shrink-0 rounded-lg bg-black object-cover" :class="phoneThumb(r.b)" loading="lazy" />
          <span v-else class="grid shrink-0 place-items-center rounded-lg bg-raised text-fg-3" :class="phoneThumb(r.b)"><Icon name="image" :size="20" /></span>
          <span class="min-w-0 flex-1 space-y-1">
            <StatusBadge v-if="!posting" :status="r.b.status" />
            <RouterLink :to="{ name: 'batch', params: { id: r.b.id } }" class="line-clamp-2 block text-body font-semibold text-fg wrap-anywhere after:absolute after:inset-0">{{ r.b.title }}</RouterLink>
            <span class="tnum block truncate text-cap text-fg-3"
              >{{ r.b.format === "reel" ? "Reel" : "Video" }}<template v-if="r.b.durationSec"> · {{ duration(r.b.durationSec) }}</template> · by {{ r.b.uploadedByName ?? "unknown" }}</span
            >
            <span class="tnum flex items-start gap-1.5 text-cap" :class="phoneNote(r.b).cls">
              <Icon v-if="phoneNote(r.b).alert" name="alert" :size="14" class="mt-px" /> {{ phoneNote(r.b).text }}
            </span>
          </span>
          <button
            v-if="stateOf(r.b)?.places.length"
            type="button"
            class="btn btn-secondary relative z-10 shrink-0 px-4"
            :aria-label="`Post “${r.b.title}”`"
            :aria-expanded="asked?.movie.id === r.b.id"
            @click="ask(r.b, 'all', $event.currentTarget as HTMLElement)"
          >
            Post
          </button>
          <Icon v-else name="chevron-right" :size="18" class="shrink-0 text-fg-3" />
        </div>

        <RouterLink v-else-if="r.kind === 'instagram'" :to="plannedPage(r.g.video)" class="panel flex items-center gap-3 p-3 active:bg-raised">
          <img v-if="r.g.video.thumbnail" :src="r.g.video.thumbnail" alt="" class="shrink-0 rounded-lg bg-black object-cover" :class="r.g.video.format === 'video' ? 'h-[54px] w-24' : 'h-24 w-[54px]'" loading="lazy" />
          <span v-else class="grid shrink-0 place-items-center rounded-lg bg-raised text-fg-3" :class="r.g.video.format === 'video' ? 'h-[54px] w-24' : 'h-24 w-[54px]'"><Icon name="film" :size="20" /></span>
          <span class="min-w-0 flex-1 space-y-1">
            <StatusBadge status="scheduled" />
            <span class="line-clamp-2 block text-body font-semibold text-fg wrap-anywhere">{{ r.g.video.title }}</span>
            <span class="tnum flex items-center gap-1.5 text-cap text-fg-3"><InstagramIcon /> <span class="sr-only">Instagram, </span>{{ reelType(r.g) }}{{ r.g.video.facebook ? "" : " · Instagram only" }}</span>
            <span class="tnum block text-cap" :class="r.g.problem ? 'text-warn' : 'text-fg-2'">{{ r.g.problem ? `${HELD[r.g.problem]} · ` : "" }}{{ when(r.g.publishAt) }}</span>
          </span>
          <Icon name="chevron-right" :size="18" class="shrink-0 text-fg-3" />
        </RouterLink>

        <!-- A photo's card: the link stretches over the card, and a draft's delete button sits above it. -->
        <div v-else class="panel relative flex min-h-[78px] items-center gap-3 p-3 active:bg-raised">
          <img v-if="r.p.imageId" :src="aiImageUrl(r.p.imageId)" alt="" loading="lazy" class="size-[54px] shrink-0 rounded-lg bg-black object-cover" />
          <span v-else class="grid size-[54px] shrink-0 place-items-center rounded-lg bg-raised text-fg-3"><Icon name="image" :size="20" /></span>
          <span class="min-w-0 flex-1 space-y-1">
            <RouterLink :to="{ name: 'post', params: { id: r.p.id } }" class="line-clamp-2 block text-body font-semibold after:absolute after:inset-0" :class="hasText(r.p) ? 'text-fg' : 'text-fg-3'">{{
              line(r.p)
            }}</RouterLink>
            <span class="tnum block truncate text-cap text-fg-3">{{ phoneLine(r.p) }}</span>
          </span>
          <button
            v-if="r.p.status === 'draft'"
            type="button"
            class="relative z-10 -mr-1.5 grid size-[44px] shrink-0 place-items-center rounded text-fg-3 active:text-bad"
            :aria-label="`Delete draft: ${line(r.p)}`"
            @click="remove(r.p)"
          >
            <Icon name="x" :size="18" />
          </button>
          <Icon v-else name="chevron-right" :size="18" class="shrink-0 text-fg-3" />
        </div>
      </li>
    </ul>
  </template>

  <template v-else-if="!loading">
    <NoPage v-if="!store.selectedPage" />
    <EmptyState v-else-if="query" graphic="no-match" :title="`Nothing here matches “${query}”`">
      <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="emit('clear')">Clear search</button>
    </EmptyState>
    <EmptyState v-else :graphic="empty.graphic" :title="empty.title" :text="empty.text">
      <RouterLink v-if="empty.to" :to="empty.to" class="btn btn-secondary max-md:h-11">{{ empty.action }}</RouterLink>
    </EmptyState>
  </template>

  <!-- What the list was checked against, and when. Only once there is something it says. -->
  <StatusBar v-if="posting && !loading && todo.states && (rows.length || todo.outCount)">
    <span class="tnum min-w-0 flex-1 wrap-anywhere" role="status">
      <!-- Phones keep the short form: the bar is one or two lines there. -->
      {{ rows.length }} to do · {{ todo.states.checkedAt ? "checked" : "not checked" }}<span class="max-md:hidden">{{ " against Facebook, YouTube and Instagram" }}</span> {{ todo.states.checkedAt ? ago(todo.states.checkedAt) : "yet" }}<template v-if="todo.outCount">
        · {{ todo.outCount }} already out everywhere<span class="max-md:hidden">{{ ` ${todo.outCount === 1 ? "is" : "are"} ${todo.showAll ? "shown" : "left out"}` }}</span></template
      >
      <span v-if="todo.problem" class="text-warn"> · {{ todo.problem }}</span>
    </span>
    <button v-if="todo.outCount" type="button" class="font-medium text-fg-2 hover:text-fg max-md:min-h-[44px]" @click="todo.showAll = !todo.showAll">{{ todo.showAll ? "Leave out" : "Show" }}<span class="max-md:hidden">{{ " them" }}</span></button>
    <button type="button" class="flex items-center gap-1.5 font-medium text-fg hover:underline disabled:opacity-60 max-md:min-h-[44px]" :disabled="todo.checking" @click="todo.checkAgain()">
      <span v-if="todo.checking" class="spinner" aria-hidden="true" /> {{ todo.checking ? "Checking…" : "Check again" }}
    </button>
  </StatusBar>
  <PostAnswer v-if="asked && stateOf(asked.movie)" :key="`${asked.movie.id}-${asked.target}`" :movie="asked.movie" :state="stateOf(asked.movie)!" :target="asked.target" :anchor="asked.anchor" @close="asked = null" @changed="todo.reload()" />
</template>
