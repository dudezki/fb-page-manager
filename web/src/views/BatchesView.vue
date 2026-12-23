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
  const list = store.pageBatches.filter(t.match);
  if (tab.value === "scheduled") return [...list].sort((a, b) => (a.scheduledFor ?? "").localeCompare(b.scheduledFor ?? ""));
  return list;
});
const count = (key: (typeof tabs)[number]["key"]) => store.pageBatches.filter(tabs.find((x) => x.key === key)!.match).length;
const thumbShape = (b: Batch) => (b.format === "reel" ? "w-[27px]" : "w-[85px]");
const phoneThumb = (b: Batch) => (b.format === "reel" ? "h-24 w-[54px]" : "h-[54px] w-24");
/** The one line a phone card has room for: what blocks the movie, or else when it goes or went live. */
function phoneNote(b: Batch): { text: string; cls: string; alert?: boolean } {
  if (!b.videoPath && !b.videoRemovedAt) return { text: "Video not uploaded", cls: "text-bad", alert: true };
  if (b.issues.some((i) => i.level === "error")) return { text: "Needs a fix", cls: "text-bad", alert: true };
  if (!b.thumbPath && !b.videoRemovedAt) return { text: "No thumbnail", cls: "text-warn", alert: true };
  if (tab.value === "scheduled" || b.status === "scheduled") return { text: when(b.scheduledFor), cls: "text-fg-2" };
  return { text: `${b.pageId ? "" : "No Page yet · "}${ago(b.createdAt)}`, cls: "text-fg-3" };
}
/** New movies the owner would miss here: they wait on other Pages. */
const elsewhere = computed(() =>
  !store.isOwner
    ? []
    : store.pages
        .filter((p) => p.id !== store.selectedPage?.id)
        .map((p) => ({ id: p.id, name: p.name, n: store.batches.filter((b) => b.pageId === p.id && b.status === "new").length }))
        .filter((p) => p.n),
);
function openNew(pageId: string) {
  store.selectPage(pageId);
  tab.value = "todo"; // where new movies are listed
}
</script>

<template>
  <header class="mb-4 flex flex-wrap items-end gap-3 md:mb-5">
    <div class="flex-1">
      <h1 class="text-page font-semibold">Uploads</h1>
      <p v-if="!store.isOwner" class="mt-1 text-small text-fg-3">The Page owner reviews and posts your uploads.</p>
      <p v-else-if="elsewhere.length" class="mt-1 flex flex-wrap gap-x-4 text-small">
        <button v-for="p in elsewhere" :key="p.id" type="button" class="text-left font-medium text-accent hover:underline max-md:min-h-[44px]" @click="openNew(p.id)">
          {{ p.n }} new on {{ p.name }}
        </button>
      </p>
    </div>
    <RouterLink to="/batches/new" class="btn btn-primary max-md:hidden"><Icon name="upload" /> Upload a movie</RouterLink>
  </header>

  <!-- Phones: the tabs become chips that scroll sideways. -->
  <div
    role="tablist"
    aria-label="Batch status"
    class="mb-4 flex gap-1 md:border-b md:border-line max-md:-mx-4 max-md:gap-2 max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]"
  >
    <button
      v-for="t in tabs"
      :key="t.key"
      role="tab"
      :aria-selected="tab === t.key"
      class="flex h-9 shrink-0 items-center gap-1.5 text-small max-md:rounded-full max-md:px-3.5 md:-mb-px md:border-b-2 md:px-3"
      :class="
        tab === t.key
          ? 'font-medium text-fg max-md:bg-fg max-md:text-app md:border-accent'
          : 'text-fg-2 hover:text-fg max-md:border max-md:border-line max-md:bg-surface md:border-transparent'
      "
      @click="tab = t.key"
    >
      {{ t.label }}
      <span v-if="store.batchesLoaded" class="tnum text-cap" :class="tab === t.key ? 'text-fg-3 max-md:text-app/60' : 'text-fg-3'">{{ count(t.key) }}</span>
    </button>
  </div>

  <UploadsSkeleton v-if="skeleton" />
  <template v-else-if="rows.length">
    <div class="panel fade-in relative overflow-x-auto max-md:hidden">
      <!-- Fixed layout: the Movie column takes what's left and long titles truncate, instead of pushing the table off screen. -->
      <table class="w-full min-w-[560px] table-fixed text-left">
        <colgroup>
          <col />
          <col class="w-48" />
          <col class="w-24" />
          <col class="w-28" />
          <col class="w-10" />
        </colgroup>
        <thead class="border-b border-line text-cap text-fg-3">
          <tr>
            <th scope="col" class="px-4 py-2.5 font-medium">Movie</th>
            <th scope="col" class="px-3 py-2.5 font-medium">Files</th>
            <th scope="col" class="px-3 py-2.5 font-medium">{{ tab === "scheduled" ? "Goes live" : "Uploaded" }}</th>
            <th scope="col" class="px-3 py-2.5 font-medium">Status</th>
            <th scope="col" class="px-4 py-2.5"><span class="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody class="divide-y divide-line">
          <tr v-for="b in rows" :key="b.id" class="cursor-pointer hover:bg-raised/60" @click="router.push({ name: 'batch', params: { id: b.id } })">
            <td class="px-4 py-3">
              <div class="flex items-center gap-3">
                <!-- Shaped like the post itself, so a 16:9 video's thumbnail isn't cropped to a sliver. -->
                <img
                  v-if="b.thumbPath"
                  :src="mediaUrl(b, 'thumbnail')"
                  alt=""
                  class="h-12 shrink-0 rounded-sm bg-black object-cover"
                  :class="thumbShape(b)"
                  loading="lazy"
                />
                <span v-else class="grid h-12 shrink-0 place-items-center rounded-sm bg-raised text-fg-3" :class="thumbShape(b)"><Icon name="image" /></span>
                <div class="min-w-0 flex-1">
                  <RouterLink
                    :to="{ name: 'batch', params: { id: b.id } }"
                    class="block truncate text-body font-medium hover:underline"
                    :title="b.title"
                    @click.stop
                  >
                    {{ b.title }}
                  </RouterLink>
                  <p class="truncate text-cap text-fg-3">by {{ b.uploadedByName ?? "unknown" }}<template v-if="!b.pageId"> · No Page yet</template></p>
                </div>
              </div>
            </td>
            <td class="px-3 py-3 text-small whitespace-nowrap">
              <p class="tnum truncate text-fg-2">
                <template v-if="b.videoPath || b.videoRemovedAt"
                  >{{ b.format === "reel" ? "Reel" : "Video" }} · {{ duration(b.durationSec) }} · {{ bytes(b.videoBytes) }}</template
                >
                <span v-else class="text-bad">Video not uploaded</span>
              </p>
              <!-- Once Facebook has the video the app deletes its stored copy on purpose; that is the expected end state, not a missing file. -->
              <p
                v-if="b.videoRemovedAt"
                class="truncate text-cap text-fg-3"
                :title="`On Facebook. The stored copy was deleted ${when(b.videoRemovedAt)} to save storage.`"
              >
                <span class="inline-flex items-center gap-1 text-ok"><Icon name="check" :size="12" /> On Facebook</span>
                <span class="sr-only">; stored copy deleted to save storage</span>
              </p>
              <p v-else class="truncate text-cap" :class="b.thumbPath ? 'text-fg-3' : 'text-warn'">
                {{ b.thumbPath ? "Thumbnail ready" : "No thumbnail" }}
                <template v-if="b.issues.some((i) => i.level === 'error')"> · <span class="text-bad">needs a fix</span></template>
              </p>
            </td>
            <td class="tnum px-3 py-3 text-small whitespace-nowrap text-fg-2">{{ tab === "scheduled" ? when(b.scheduledFor) : ago(b.createdAt) }}</td>
            <td class="px-3 py-3"><StatusBadge :status="b.status" /></td>
            <td class="px-4 py-3 text-right text-fg-3"><Icon name="chevron-right" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <!-- Phones: one stacked card per movie; the whole card opens it. -->
    <ul class="fade-in space-y-3 md:hidden">
      <li v-for="b in rows" :key="b.id">
        <RouterLink :to="{ name: 'batch', params: { id: b.id } }" class="panel flex items-center gap-3 p-3 active:bg-raised">
          <img
            v-if="b.thumbPath"
            :src="mediaUrl(b, 'thumbnail')"
            alt=""
            class="shrink-0 rounded-lg bg-black object-cover"
            :class="phoneThumb(b)"
            loading="lazy"
          />
          <span v-else class="grid shrink-0 place-items-center rounded-lg bg-raised text-fg-3" :class="phoneThumb(b)"><Icon name="image" :size="20" /></span>
          <span class="min-w-0 flex-1 space-y-1">
            <StatusBadge :status="b.status" />
            <span class="line-clamp-2 block text-body font-semibold text-fg">{{ b.title }}</span>
            <span class="tnum block truncate text-cap text-fg-3"
              >{{ b.format === "reel" ? "Reel" : "Video" }}<template v-if="b.durationSec"> · {{ duration(b.durationSec) }}</template> · by
              {{ b.uploadedByName ?? "unknown" }}</span
            >
            <span class="tnum flex items-start gap-1.5 text-cap" :class="phoneNote(b).cls">
              <Icon v-if="phoneNote(b).alert" name="alert" :size="14" class="mt-px" /> {{ phoneNote(b).text }}
            </span>
          </span>
          <Icon name="chevron-right" :size="18" class="shrink-0 text-fg-3" />
        </RouterLink>
      </li>
    </ul>
  </template>

  <section v-else-if="store.batchesLoaded" class="panel fade-in px-6 py-12 text-center">
    <span class="mx-auto mb-3 grid size-10 place-items-center rounded-lg bg-raised text-fg-3"><Icon name="film" :size="20" /></span>
    <h2 class="text-section font-semibold">{{ store.pageBatches.length ? "Nothing here" : "No uploads yet" }}</h2>
    <p v-if="!store.pageBatches.length" class="mx-auto mt-1 max-w-[52ch] text-small text-fg-2">
      Upload one movie at a time: the .mp4 and a thumbnail. Then write a short description and let the AI draft the caption.
    </p>
    <RouterLink v-if="!store.pageBatches.length" to="/batches/new" class="btn btn-primary mt-4"><Icon name="upload" /> Upload a movie</RouterLink>
  </section>
</template>
