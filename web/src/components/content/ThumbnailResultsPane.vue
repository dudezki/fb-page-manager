<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api, type ThumbnailChange, type ThumbnailResults } from "../../api";
import { useSkeleton } from "../../composables/useSkeleton";
import { useHoverCard } from "../../lib/hoverCard";
import { changes, dayOf, KIND_LABEL, MIN_RESULTS, resultLabel, signed, timeOf, toneOf } from "../../lib/thumbnailResults";
import { useAppStore } from "../../stores/app";
import Icon from "../Icon.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import StatusBar from "../StatusBar.vue";
import ThumbnailHoverCard from "./ThumbnailHoverCard.vue";
import ThumbnailPicture from "./ThumbnailPicture.vue";
import ThumbnailResultDrawer from "./ThumbnailResultDrawer.vue";

/** Every thumbnail changed on this Page and whether it helped (Figma 73 B): each kind on top, then the changes. */
const store = useAppStore();
const page = computed(() => store.selectedPage);
const data = ref<ThumbnailResults | null>(null);
const failed = ref(false);
const loading = ref(false);
const skeleton = useSkeleton(loading);
let run = 0;
async function load(quiet = false) {
  const id = page.value?.id;
  if (!id) return;
  const mine = ++run;
  if (!quiet) {
    data.value = null;
    loading.value = true;
  }
  failed.value = false;
  try {
    const r = await api.thumbnailResults(id);
    if (mine === run) data.value = r;
  } catch {
    if (mine === run) failed.value = !quiet;
  } finally {
    if (mine === run) loading.value = false;
  }
}
watch(() => page.value?.id, () => load(), { immediate: true });

const open = ref<ThumbnailChange | null>(null);
const hover = useHoverCard<ThumbnailChange>(200);
const { item: hovered, anchor: hoverAnchor, open: hovering } = hover;
function show(c: ThumbnailChange) {
  hover.close();
  open.value = c;
}
/** The pictures lie over the row's button: a press on them is a press on it, so focus comes back to the row. */
function pressRow(e: MouseEvent) {
  const row = (e.currentTarget as HTMLElement).closest("tr")!.querySelector("button")!;
  row.focus({ preventScroll: true });
  row.click();
}
/** The whole row is the title's button, so the pictures answer to the mouse and the button only to the keyboard. */
const onMouse = (c: ThumbnailChange) => {
  const { onPointerenter, onPointerleave } = hover.bind(c);
  return c.hasBefore || c.hasAfter ? { onPointerenter, onPointerleave } : {};
};
const onKeyboard = (c: ThumbnailChange) => {
  const { onFocus, onBlur } = hover.bind(c);
  return c.hasBefore || c.hasAfter ? { onFocus, onBlur } : {};
};
const whole = (n: number) => Math.round(n).toLocaleString();
const views = (c: ThumbnailChange) => (c.before !== null && c.after !== null ? `${whole(c.before)} → ${whole(c.after)}` : "");
/** "today", "yesterday" or the date. */
const saved = computed(() => {
  const iso = data.value?.viewsSavedAt;
  if (!iso) return null;
  const ago = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  return `Views saved ${ago === 0 ? "today" : ago === 1 ? "yesterday" : dayOf(iso)} at ${timeOf(iso)}`;
});
const tone = (c: ThumbnailChange) => (c.outcome === "better" || c.outcome === "worse" ? toneOf(c.percent) : "text-fg-3");
</script>

<template>
  <div class="min-w-0">
    <SkeletonRegion v-if="skeleton" label="Loading thumbnail results…">
      <div class="grid grid-cols-2 border-t border-line md:grid-cols-4">
        <div v-for="i in 4" :key="i" class="h-[80px] max-md:h-[96px] border-b border-line px-4 py-3.5"><span class="bone block h-7 w-16" /><span class="bone mt-2 block h-4 w-28 max-w-full" /></div>
      </div>
      <div class="h-9 border-b border-line max-md:hidden" />
      <div v-for="i in 6" :key="i" class="flex h-12 items-center gap-4 border-b border-line px-4 max-md:h-[84px]"><span class="bone h-7 w-11 rounded-sm max-md:size-14" /><span class="bone h-4 w-1/3" /></div>
    </SkeletonRegion>

    <div v-else-if="failed" class="flex items-center gap-3 border-t border-line px-4 py-6" role="alert">
      <p class="text-small text-bad">Couldn't load the results</p>
      <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="load()">Try again</button>
    </div>

    <div v-else-if="data && !data.changes.length" class="border-t border-line px-4 py-6">
      <p class="text-body font-medium">No thumbnails changed yet</p>
      <p class="mt-1 text-small text-fg-2">Change one on any video and its result appears here after 7 days.</p>
    </div>

    <template v-else-if="data">
      <ul class="grid grid-cols-2 border-t border-line md:grid-cols-4" aria-label="How each kind of thumbnail does">
        <li v-for="k in data.kinds" :key="k.kind" class="border-line px-4 py-3.5 max-md:border-b max-md:odd:border-r md:border-b md:not-last:border-r">
          <p class="tnum text-[20px] leading-7" :class="k.percent === null ? 'font-medium text-fg-3' : ['font-semibold', k.percent > 0 ? 'text-ok' : k.percent < 0 ? 'text-warn' : 'text-fg-2']">{{ k.percent === null ? "Not enough yet" : signed(k.percent) }}</p>
          <p class="mt-1 flex flex-wrap justify-between gap-x-3 text-small">
            {{ KIND_LABEL[k.kind] }} <span class="tnum text-cap text-fg-3 max-md:w-full">{{ k.percent === null ? `${k.results} of ${changes(MIN_RESULTS)}` : changes(k.results) }}</span>
          </p>
        </li>
      </ul>

      <!-- Wide screens: a table. Its rows open the change. -->
      <div class="overflow-x-auto max-md:hidden">
        <table class="w-full min-w-[720px] table-fixed text-small">
          <thead>
            <tr class="h-9 border-b border-line text-left text-cap text-fg-3 [&>th]:px-4 [&>th]:font-normal">
              <th>Video</th>
              <th class="w-[150px]">Thumbnail</th>
              <th class="w-[140px]">Kind</th>
              <th class="w-[90px]">Changed</th>
              <th class="w-[120px]">Views a day</th>
              <th class="w-[140px]">Result</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in data.changes" :key="c.id" class="relative h-12 border-b border-line text-fg-2 focus-within:bg-raised hover:bg-raised [&>td]:px-4">
              <td>
                <button type="button" class="block w-full truncate text-left font-medium text-fg after:absolute after:inset-0 after:content-['']" aria-haspopup="dialog" v-bind="onKeyboard(c)" @click="show(c)">{{ c.title || "Untitled" }}</button>
              </td>
              <td>
                <span class="relative z-10 flex w-fit cursor-pointer items-center gap-2" v-bind="onMouse(c)" @click="pressRow">
                  <ThumbnailPicture :change="c" side="before" class="h-7 w-11 rounded-sm" />
                  <Icon name="arrow-right" :size="12" class="text-fg-3" />
                  <ThumbnailPicture :change="c" side="after" class="h-7 w-11 rounded-sm" />
                </span>
              </td>
              <td>{{ KIND_LABEL[c.kind] }}</td>
              <td class="tnum">{{ dayOf(c.changedAt) }}</td>
              <td class="tnum">{{ views(c) }}</td>
              <td class="tnum" :class="tone(c)">{{ resultLabel(c) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Phones: cards, opening the same detail as a bottom sheet. -->
      <ul class="md:hidden">
        <li v-for="c in data.changes" :key="c.id" class="border-b border-line">
          <button type="button" class="flex w-full items-center gap-3 py-3 text-left" aria-haspopup="dialog" @click="open = c">
            <ThumbnailPicture :change="c" side="after" class="size-14 shrink-0 rounded-md" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-body font-medium">{{ c.title || "Untitled" }}</span>
              <span class="tnum block text-cap text-fg-3">{{ KIND_LABEL[c.kind] }} · {{ dayOf(c.changedAt) }}</span>
              <span class="tnum block text-cap" :class="tone(c)">{{ resultLabel(c) }}</span>
            </span>
          </button>
        </li>
      </ul>

      <StatusBar>
        <span v-if="saved">{{ saved }}</span>
        <span class="tnum ml-auto">{{ changes(data.changes.length) }}</span>
      </StatusBar>
    </template>
    <ThumbnailHoverCard :change="hovered" :anchor="hoverAnchor" :open="hovering" />
    <ThumbnailResultDrawer :change="open" @close="open = null" @put-back="load(true)" />
  </div>
</template>
