<script setup lang="ts">
import { computed, ref } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { mediaUrl, type Batch } from "../api";
import Icon from "../components/Icon.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { ago, bytes, duration, when } from "../format";
import { useAppStore } from "../stores/app";
import UploadsSkeleton from "../components/skeletons/UploadsSkeleton.vue";
import { useSkeleton } from "../composables/useSkeleton";

const store = useAppStore();
const router = useRouter();

const tabs = [
  { key: "todo", label: "To do", match: (b: Batch) => ["new", "in_progress", "failed"].includes(b.status) },
  { key: "scheduled", label: "Scheduled", match: (b: Batch) => ["scheduled", "uploading"].includes(b.status) },
  { key: "published", label: "Published", match: (b: Batch) => ["published", "removed"].includes(b.status) },
  { key: "all", label: "All", match: () => true },
] as const;
const skeleton = useSkeleton(() => !store.batchesLoaded);
const tab = ref<(typeof tabs)[number]["key"]>("todo");

const rows = computed(() => {
  const t = tabs.find((x) => x.key === tab.value)!;
  const list = store.batches.filter(t.match);
  if (tab.value === "scheduled") return [...list].sort((a, b) => (a.scheduledFor ?? "").localeCompare(b.scheduledFor ?? ""));
  return list;
});
const count = (key: (typeof tabs)[number]["key"]) => store.batches.filter(tabs.find((x) => x.key === key)!.match).length;
const thumbShape = (b: Batch) => (b.format === "reel" ? "w-[27px]" : "w-[85px]");
const pageName = (id: string | null) => store.pages.find((p) => p.id === id)?.name ?? null;
</script>

<template>
  <header class="mb-5 flex flex-wrap items-end gap-3">
    <div class="flex-1">
      <h1 class="text-page font-semibold">Uploads</h1>
      <p class="mt-1 text-small text-fg-3">
        {{ store.isOwner ? "Everything uploaded by you and your contributors." : "Uploads for your Pages. The Page owner reviews and posts them." }}
      </p>
    </div>
    <RouterLink to="/batches/new" class="btn btn-primary"><Icon name="upload" /> Upload a movie</RouterLink>
  </header>

  <div role="tablist" aria-label="Batch status" class="mb-4 flex gap-1 border-b border-line">
    <button
      v-for="t in tabs"
      :key="t.key"
      role="tab"
      :aria-selected="tab === t.key"
      class="-mb-px flex h-9 items-center gap-1.5 border-b-2 px-3 text-small"
      :class="tab === t.key ? 'border-accent font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg'"
      @click="tab = t.key"
    >
      {{ t.label }} <span v-if="store.batchesLoaded" class="tnum text-cap text-fg-3">{{ count(t.key) }}</span>
    </button>
  </div>

  <UploadsSkeleton v-if="skeleton" />
  <div v-else-if="rows.length" class="panel fade-in overflow-x-auto">
    <!-- Fixed layout: the Movie column takes what's left and long titles truncate, instead of pushing the table off screen. -->
    <table class="w-full min-w-[680px] table-fixed text-left">
      <colgroup>
        <col />
        <col class="w-48" />
        <col class="w-36" />
        <col class="w-24" />
        <col class="w-28" />
        <col class="w-10" />
      </colgroup>
      <thead class="border-b border-line text-cap text-fg-3">
        <tr>
          <th scope="col" class="px-4 py-2.5 font-medium">Movie</th>
          <th scope="col" class="px-3 py-2.5 font-medium">Files</th>
          <th scope="col" class="px-3 py-2.5 font-medium">Page</th>
          <th scope="col" class="px-3 py-2.5 font-medium">{{ tab === "scheduled" ? "Goes live" : "Uploaded" }}</th>
          <th scope="col" class="px-3 py-2.5 font-medium">Status</th>
          <th scope="col" class="px-4 py-2.5"><span class="sr-only">Open</span></th>
        </tr>
      </thead>
      <tbody class="divide-y divide-line">
        <tr
          v-for="b in rows"
          :key="b.id"
          class="cursor-pointer hover:bg-raised/60"
          @click="router.push({ name: 'batch', params: { id: b.id } })"
        >
          <td class="px-4 py-3">
            <div class="flex items-center gap-3">
              <!-- Shaped like the post itself, so a 16:9 video's thumbnail isn't cropped to a sliver. -->
              <img v-if="b.thumbPath" :src="mediaUrl(b, 'thumbnail')" alt="" class="h-12 shrink-0 rounded-sm bg-black object-cover" :class="thumbShape(b)" loading="lazy" />
              <span v-else class="grid h-12 shrink-0 place-items-center rounded-sm bg-raised text-fg-3" :class="thumbShape(b)"><Icon name="image" /></span>
              <div class="min-w-0 flex-1">
                <RouterLink :to="{ name: 'batch', params: { id: b.id } }" class="block truncate text-body font-medium hover:underline" :title="b.title" @click.stop>
                  {{ b.title }}
                </RouterLink>
                <p class="truncate text-cap text-fg-3">by {{ b.uploadedByName ?? "unknown" }}</p>
              </div>
            </div>
          </td>
          <td class="px-3 py-3 text-small whitespace-nowrap">
            <p class="tnum truncate text-fg-2">
              <template v-if="b.videoPath || b.videoRemovedAt">{{ b.format === "reel" ? "Reel" : "Video" }} · {{ duration(b.durationSec) }} · {{ bytes(b.videoBytes) }}</template>
              <span v-else class="text-bad">Video not uploaded</span>
            </p>
            <!-- Once Facebook has the video the app deletes its stored copy on purpose; that is the expected end state, not a missing file. -->
            <p v-if="b.videoRemovedAt" class="truncate text-cap text-fg-3" :title="`On Facebook. The stored copy was deleted ${when(b.videoRemovedAt)} to save storage.`">
              <span class="inline-flex items-center gap-1 text-ok"><Icon name="check" :size="12" /> On Facebook</span>
              <span class="sr-only">; stored copy deleted to save storage</span>
            </p>
            <p v-else class="truncate text-cap" :class="b.thumbPath ? 'text-fg-3' : 'text-warn'">
              {{ b.thumbPath ? "Thumbnail ready" : "No thumbnail" }}
              <template v-if="b.issues.some((i) => i.level === 'error')"> · <span class="text-bad">needs a fix</span></template>
            </p>
          </td>
          <td class="truncate px-3 py-3 text-small text-fg-2" :title="pageName(b.pageId) ?? undefined">{{ pageName(b.pageId) ?? "—" }}</td>
          <td class="tnum px-3 py-3 text-small whitespace-nowrap text-fg-2">{{ tab === "scheduled" ? when(b.scheduledFor) : ago(b.createdAt) }}</td>
          <td class="px-3 py-3"><StatusBadge :status="b.status" /></td>
          <td class="px-4 py-3 text-right text-fg-3"><Icon name="chevron-right" /></td>
        </tr>
      </tbody>
    </table>
  </div>

  <section v-else-if="store.batchesLoaded" class="panel fade-in px-6 py-12 text-center">
    <span class="mx-auto mb-3 grid size-10 place-items-center rounded-lg bg-raised text-fg-3"><Icon name="film" :size="20" /></span>
    <h2 class="text-section font-semibold">{{ store.batches.length ? "Nothing here" : "No uploads yet" }}</h2>
    <p v-if="!store.batches.length" class="mx-auto mt-1 max-w-[52ch] text-small text-fg-2">
      Upload one movie at a time: the .mp4 and a thumbnail. Then write a short description and let the AI draft the caption.
    </p>
    <RouterLink v-if="!store.batches.length" to="/batches/new" class="btn btn-primary mt-4"><Icon name="upload" /> Upload a movie</RouterLink>
  </section>
</template>
