<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { api, mediaUrl, type Batch, type FacebookStatus, type VideoStats } from "../api";
import { bytes, duration, when } from "../format";
import { useAppStore } from "../stores/app";
import FacebookCard from "./FacebookCard.vue";
import Icon from "./Icon.vue";
import PostToInstagramDrawer from "./PostToInstagramDrawer.vue";
import PostToYouTubeDrawer from "./PostToYouTubeDrawer.vue";
import VideoPlayer from "./VideoPlayer.vue";
import InstagramCopyStatus from "./InstagramCopyStatus.vue";
import YouTubeCopyStatus from "./YouTubeCopyStatus.vue";

/**
 * A movie Facebook has, or is being sent: a read-only record in the same layout as a posted photo (Figma 28f).
 * Sections with nothing to show are left out, and Facebook's own status only speaks up when something needs attention.
 */
const props = defineProps<{ batch: Batch; status: FacebookStatus | null; checking: boolean; error: string | null }>();
const emit = defineEmits<{ check: [] }>();
const store = useAppStore();

const page = computed(() => store.pages.find((p) => p.id === props.batch.pageId) ?? null);
const scheduled = computed(() => props.batch.status === "scheduled");
const sending = computed(() => props.batch.status === "uploading");
const gone = computed(() => props.batch.status === "removed" || props.status?.state === "missing");
const liveAt = computed(() => props.batch.scheduledFor ?? props.batch.submittedAt ?? props.batch.updatedAt);
const overdue = computed(() => scheduled.value && Date.parse(liveAt.value) < Date.now());
const link = computed(() => (gone.value ? null : props.batch.fbPermalink));

/** What Facebook says, unless all is well. */
const notice = computed(() => {
  const s = props.status;
  if (gone.value) return { bad: true, text: "Facebook no longer has this video. It was deleted or taken down." };
  if (!s) return null;
  if (s.state === "processing")
    return { bad: false, text: `Facebook is still processing the video${s.progress !== null ? `, ${s.progress}%` : ""}. Long movies can take an hour or more.` };
  return s.message ? { bad: s.state === "error", text: s.message } : null;
});

const text = computed(() => [props.batch.caption.trim(), props.batch.hashtags.join(" ")].filter(Boolean).join("\n\n"));
const facts = computed(() => {
  const b = props.batch;
  return [
    { label: scheduled.value || sending.value ? "Posts as" : "Posted as", value: b.format === "reel" ? "Reel" : "Video" },
    b.durationSec !== null ? { label: "Length", value: duration(b.durationSec) } : null,
    b.width && b.height ? { label: "Size", value: `${b.width}×${b.height}` } : null,
    b.uploadedByName ? { label: "Uploaded by", value: b.uploadedByName } : null,
  ].filter((f) => f !== null);
});

const ratio = computed(() => {
  const { width, height, format } = props.batch;
  return width && height ? width / height : format === "reel" ? 9 / 16 : 16 / 9;
});
// Only the super admin may play a Page's videos from Facebook or read their numbers (DEPLOY.md, roles).
const playsFromFacebook = computed(() => !props.batch.videoPath && !!props.batch.fbVideoId && !!props.batch.pageId && !gone.value && !sending.value && store.isOwner);

// ---- YouTube and Instagram, now or later (Figma 86, 101 C) ----
const live = computed(() => (props.batch.status === "published" && !gone.value && props.batch.pageId && props.batch.fbVideoId ? { pageId: props.batch.pageId, videoId: props.batch.fbVideoId } : null));
const youtube = ref<InstanceType<typeof YouTubeCopyStatus> | null>(null);
const sendingToYouTube = ref(false);
const instagram = ref<InstanceType<typeof InstagramCopyStatus> | null>(null);
const sendingToInstagram = ref(false);
const changingInstagram = ref(false);
function toInstagram(change: boolean) {
  changingInstagram.value = change;
  sendingToInstagram.value = true;
}
/** One sent to Instagram alone can also be changed while Facebook doesn't have the movie yet. */
const forInstagram = computed(() => live.value ?? { pageId: props.batch.pageId ?? "", movieId: props.batch.id });
const asVideo = computed(() => ({
  title: props.batch.title,
  text: text.value,
  about: [props.batch.format === "reel" ? "Reel" : "Video", props.batch.durationSec !== null ? duration(props.batch.durationSec) : "", new Date(liveAt.value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })].filter(Boolean).join(" · "),
  thumbnail: props.batch.thumbPath ? mediaUrl(props.batch, "thumbnail") : null,
}));

const stats = ref<VideoStats | null>(null);
const statsAt = ref("");
const statsError = ref<string | null>(null);
const statsLoading = ref(false);
const hasStats = computed(() => props.batch.status === "published" && !gone.value && store.isOwner && !!props.batch.fbVideoId && !!props.batch.pageId);
async function loadStats() {
  const { id, pageId, fbVideoId, format } = props.batch;
  statsLoading.value = true;
  statsError.value = null;
  try {
    const r = await api.videoStats(pageId!, format, [fbVideoId!]);
    if (props.batch.id !== id) return;
    stats.value = r.stats[fbVideoId!] ?? { views: null, reactions: null };
    statsAt.value = new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  } catch (e) {
    if (props.batch.id === id) statsError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (props.batch.id === id) statsLoading.value = false;
  }
}
watch(
  () => [props.batch.id, hasStats.value] as const,
  ([, on]) => {
    stats.value = null;
    statsError.value = null;
    statsLoading.value = false;
    if (on) void loadStats();
  },
  { immediate: true },
);
// ---- Repost: Facebook no longer has it, so it starts again as a new movie with the same words and thumbnail ----
const router = useRouter();
const reposting = ref(false);
const repostError = ref<string | null>(null);
async function repost() {
  if (reposting.value) return;
  reposting.value = true;
  repostError.value = null;
  try {
    const { batch } = await api.repostMovie(props.batch.id);
    await router.push({ name: "batch", params: { id: batch.id } });
  } catch (e) {
    repostError.value = e instanceof Error ? e.message : String(e);
  } finally {
    reposting.value = false;
  }
}
const count = (n: number | null | undefined, one: string) => (n == null ? [] : [`${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`]);
</script>

<template>
  <header class="mb-3.5 border-b border-line pb-3">
    <RouterLink to="/content" class="-ml-1 mb-1 inline-flex h-8 items-center gap-1 text-small text-fg-2 hover:text-fg max-md:h-11"
      ><Icon name="chevron-left" :size="16" /> Content</RouterLink
    >
    <div class="flex flex-wrap items-end gap-x-6 gap-y-3">
      <div class="min-w-[200px] flex-1">
        <h1 class="line-clamp-2 text-page font-semibold break-words">{{ batch.title }}</h1>
        <p class="mt-1 text-small text-fg-2">
          <template v-if="sending">Sending to Facebook</template>
          <template v-else-if="scheduled">Scheduled on Facebook for <span class="tnum font-medium text-fg">{{ when(batch.scheduledFor) }}</span></template>
          <template v-else>Posted {{ when(liveAt) }}</template>
          <template v-if="page"> · {{ page.name }}</template>
          <span v-if="overdue" class="block text-warn">That time has passed and the app hasn't confirmed it is live. It updates with the next sync.</span>
          <span v-else-if="scheduled" class="block text-cap text-fg-3">Change or cancel it in Meta Business Suite.</span>
        </p>
      </div>
      <button v-if="gone && store.isOwner" type="button" class="btn btn-primary max-md:min-h-[44px] max-md:w-full" :disabled="reposting" @click="repost">
        <span v-if="reposting" class="spinner" aria-hidden="true" /><Icon v-else name="reuse" /> Repost
      </button>
      <a v-if="link" :href="link" target="_blank" rel="noopener noreferrer" class="btn btn-secondary max-md:hidden">View on Facebook <Icon name="arrow-up-right" /></a>
    </div>
  </header>

  <p v-if="error || repostError" role="alert" class="notice notice-bad mb-4">{{ error ?? repostError }}</p>
  <div v-if="sending" class="mb-4 text-small text-fg-2">
    <template v-if="batch.format === 'video'">
      <p>
        <span v-if="batch.uploadProgress !== null" class="tnum font-medium text-fg">{{ Math.floor(batch.uploadProgress * 100) }}% sent. </span>You can switch
        pages; keep the tab open. If you close it, reopen the app within 20 minutes to resume.
      </p>
      <span
        class="mt-2 block h-1.5 overflow-hidden rounded-full bg-hover"
        role="progressbar"
        aria-label="Upload to Facebook"
        :aria-valuenow="Math.round((batch.uploadProgress ?? 0) * 100)"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <span
          class="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none"
          :style="{ width: `${(batch.uploadProgress ?? 0) * 100}%` }"
        />
      </span>
    </template>
    <p v-else>Uploading the Reel to Facebook.</p>
  </div>
  <p v-if="notice" class="mb-4 text-small" :class="notice.bad ? 'text-bad' : 'text-warn'" aria-live="polite">
    {{ notice.text }}
    <button v-if="batch.status !== 'removed'" type="button" class="ml-1 font-medium text-accent hover:underline max-md:min-h-11" :disabled="checking" @click="emit('check')">
      {{ checking ? "Checking…" : "Check again" }}
    </button>
  </p>
  <ul v-if="batch.warnings.length" class="notice notice-warn mb-4 space-y-1">
    <li v-for="w in batch.warnings" :key="w">{{ w }}</li>
  </ul>

  <div class="grid grid-cols-[minmax(0,1fr)] gap-x-8 lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_1fr]">
    <dl class="flex min-w-0 flex-wrap gap-x-6 gap-y-1 border-b border-line pb-3.5 lg:col-start-1">
      <div v-for="f in facts" :key="f.label" class="flex items-baseline gap-1.5">
        <dt class="text-cap text-fg-3">{{ f.label }}</dt>
        <dd class="tnum text-small font-medium">{{ f.value }}</dd>
      </div>
    </dl>

    <!-- As people see it; after the facts on phones -->
    <aside aria-labelledby="pm-fb" class="min-w-0 max-lg:border-b max-lg:border-line max-lg:py-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
      <h2 id="pm-fb" class="mb-2 text-body font-semibold">
        On Facebook <span v-if="!gone" class="ml-1 text-cap font-normal text-fg-3">As people {{ scheduled || sending ? "will " : "" }}see it</span>
      </h2>
      <FacebookCard :page="page" :time="when(liveAt)" :text="text" :counts="count(stats?.reactions, 'reaction')">
        <!-- In the video's own shape, but never taller than a phone screen. -->
        <div class="bg-black">
          <div class="relative mx-auto overflow-hidden" :style="{ aspectRatio: ratio, width: `min(100%, ${Math.round(570 * ratio)}px)` }">
            <video
              v-if="batch.videoPath"
              :key="batch.videoPath"
              :src="mediaUrl(batch, 'video')"
              :poster="batch.thumbPath ? mediaUrl(batch, 'thumbnail') : undefined"
              :aria-label="batch.title"
              controls
              playsinline
              preload="metadata"
              class="absolute inset-0 size-full object-contain"
            />
            <template v-else>
              <img v-if="batch.thumbPath" :src="mediaUrl(batch, 'thumbnail')" alt="" class="absolute inset-0 size-full object-cover" />
              <VideoPlayer
                v-if="playsFromFacebook"
                :key="batch.fbVideoId!"
                :page-id="batch.pageId!"
                :video-id="batch.fbVideoId!"
                :label="batch.title || 'the video'"
                :length-sec="batch.durationSec"
                current
              />
            </template>
          </div>
        </div>
      </FacebookCard>
      <div v-if="hasStats" class="mt-3 flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-cap" aria-live="polite">
        <template v-if="statsLoading && !stats"><span class="bone h-3 w-40" aria-hidden="true" /><span class="sr-only">Getting the numbers from Facebook…</span></template>
        <span v-else-if="statsError" class="text-bad">{{ statsError }}</span>
        <template v-else-if="stats">
          <span v-for="v in count(stats.views, 'view')" :key="v" class="tnum text-fg-2">{{ v }}</span>
          <span class="text-fg-3">{{ stats.views === null && stats.reactions === null ? "Facebook has no numbers for it yet" : `From Facebook at ${statsAt}` }}</span>
        </template>
        <button v-if="!statsLoading && (stats || statsError)" type="button" class="font-medium text-fg-2 hover:text-fg max-md:min-h-11" @click="loadStats">
          {{ statsError ? "Try again" : "Refresh" }}
        </button>
      </div>
    </aside>

    <div class="flex min-w-0 flex-col divide-y divide-line lg:col-start-1 lg:row-start-2">
      <YouTubeCopyStatus v-if="store.isOwner" :batch-id="batch.id" :batch-status="batch.status" :page-id="batch.pageId" ref="youtube" :video="live" @send="sendingToYouTube = true" />
      <InstagramCopyStatus v-if="store.isOwner && store.me?.app.instagram" :batch-id="batch.id" :batch-status="batch.status" :page-id="batch.pageId" ref="instagram" :video="live" :title="batch.title" @send="toInstagram(false)" @change="toInstagram(true)" />
      <section v-if="batch.caption.trim() || batch.hashtags.length" aria-labelledby="pm-caption" class="flex flex-col gap-2 py-4">
        <h2 id="pm-caption" class="text-body font-semibold">
          Caption <span v-if="batch.captionProvider" class="ml-1 text-cap font-normal text-fg-3">Draft {{ batch.captionDraft }} by {{ batch.captionProvider }}</span>
        </h2>
        <p v-if="batch.caption.trim()" class="max-w-[75ch] text-body break-words whitespace-pre-line">{{ batch.caption.trim() }}</p>
        <p v-if="batch.hashtags.length" class="text-body break-words text-accent">{{ batch.hashtags.join(" ") }}</p>
      </section>
      <section v-if="batch.description.trim()" aria-labelledby="pm-desc" class="flex flex-col gap-2 py-4">
        <h2 id="pm-desc" class="text-body font-semibold">Your description</h2>
        <p class="max-w-[75ch] text-body break-words whitespace-pre-line">{{ batch.description.trim() }}</p>
      </section>
      <section v-if="batch.videoName || batch.thumbName" aria-labelledby="pm-files" class="flex flex-col gap-2 py-4">
        <h2 id="pm-files" class="text-body font-semibold">Files</h2>
        <ul class="space-y-1.5">
          <li v-if="batch.videoName" class="flex items-center gap-2">
            <Icon name="film" class="shrink-0 text-fg-3" />
            <span class="min-w-0 truncate font-mono text-cap" :title="batch.videoName">{{ batch.videoName }}</span>
            <span v-if="batch.videoBytes !== null" class="tnum shrink-0 text-cap text-fg-3">{{ bytes(batch.videoBytes) }}</span>
          </li>
          <li v-if="batch.thumbName" class="flex items-center gap-2">
            <Icon name="image" class="shrink-0 text-fg-3" />
            <span class="min-w-0 truncate font-mono text-cap" :title="batch.thumbName">{{ batch.thumbName }}</span>
          </li>
        </ul>
        <p v-if="batch.videoRemovedAt" class="text-cap text-fg-3">The stored copy of the video was deleted on {{ when(batch.videoRemovedAt) }} to save storage.</p>
      </section>
    </div>
  </div>

  <PostToYouTubeDrawer v-if="live && store.isOwner" afresh :open="sendingToYouTube" :video="live" :info="asVideo" @close="sendingToYouTube = false" @changed="youtube?.load()" />
  <PostToInstagramDrawer v-if="store.isOwner && store.me?.app.instagram" afresh :change="changingInstagram" :open="sendingToInstagram" :video="forInstagram" :info="asVideo" @close="sendingToInstagram = false" @changed="instagram?.load()" />

  <template v-if="link">
    <div class="h-20 md:hidden" aria-hidden="true" />
    <div class="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-sidebar/95 px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] backdrop-blur md:hidden">
      <a :href="link" target="_blank" rel="noopener noreferrer" class="btn btn-secondary min-h-11 w-full justify-center">View on Facebook <Icon name="arrow-up-right" /></a>
    </div>
  </template>
</template>
