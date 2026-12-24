<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api, type ThumbnailChange, type ThumbnailResult } from "../../api";
import { answer, dayOf, KIND_LABEL, toneOf } from "../../lib/thumbnailResults";
import { boxOf } from "../../lib/thumbnailShape";
import Drawer from "../Drawer.vue";
import Icon from "../Icon.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import ThumbnailPicture from "./ThumbnailPicture.vue";
import ViewsByDay from "./ViewsByDay.vue";

/** One thumbnail change: the answer, the days behind it, and the thumbnails the video had before (Figma 73 C). */
const props = defineProps<{ change: ThumbnailChange | null }>();
const emit = defineEmits<{ close: []; "put-back": [videoId: string, thumbnail: string | null] }>();

const shown = ref<ThumbnailChange | null>(null); // stays while the drawer slides out
const detail = ref<ThumbnailResult | null>(null);
const error = ref<string | null>(null);
let run = 0;
async function load() {
  const c = shown.value;
  if (!c) return;
  const mine = ++run;
  detail.value = null;
  error.value = null;
  try {
    const r = await api.thumbnailResult(c.id);
    if (mine === run) detail.value = r;
  } catch (e) {
    if (mine === run) error.value = e instanceof Error ? e.message : String(e);
  }
}
watch(
  () => props.change,
  (c) => {
    asking.value = null;
    putError.value = null;
    if (!c) return;
    shown.value = c;
    void load();
  },
);
const said = computed(() => shown.value && answer(shown.value));

// ---- Put it back: asks once, because it changes the video on Facebook ------------------------------------
const asking = ref<string | null>(null);
const putting = ref(false);
const putError = ref<string | null>(null);
async function putBack(id: string) {
  const videoId = shown.value!.videoId;
  putting.value = true;
  putError.value = null;
  try {
    const { thumbnail } = await api.putThumbnailBack(id);
    emit("put-back", videoId, thumbnail);
    emit("close");
  } catch (e) {
    putError.value = e instanceof Error ? e.message : String(e);
  } finally {
    putting.value = false;
    asking.value = null;
  }
}
/** Each picture in its own shape: half the drawer wide at most, or 340px tall. */
const box = (c: ThumbnailChange, side: "before" | "after") => boxOf(c, side, "calc(50% - 20px)", "340px");
const kindOf = (k: keyof typeof KIND_LABEL | null) => (k === null ? "First thumbnail" : k === "earlier" ? "Put back earlier" : KIND_LABEL[k]);
</script>

<template>
  <Drawer :open="!!change" :title="shown?.title || 'Untitled'" :locked="putting" @close="emit('close')">
    <template v-if="shown && said">
      <div class="flex items-center gap-3">
        <figure class="min-w-0" :style="{ width: box(shown, 'before').width }">
          <ThumbnailPicture :change="shown" side="before" alt="Thumbnail before the change" whole class="w-full rounded-md" :style="{ aspectRatio: box(shown, 'before').aspectRatio }" />
          <figcaption class="mt-2 text-cap text-fg-3">Before<template v-if="detail?.beforeKind"> · {{ kindOf(detail.beforeKind) }}</template></figcaption>
        </figure>
        <Icon name="arrow-right" class="shrink-0 text-fg-3" />
        <figure class="min-w-0" :style="{ width: box(shown, 'after').width }">
          <ThumbnailPicture :change="shown" side="after" alt="Thumbnail after the change" whole class="w-full rounded-md" :style="{ aspectRatio: box(shown, 'after').aspectRatio }" />
          <figcaption class="mt-2 text-cap text-fg-3">Since {{ dayOf(shown.changedAt) }} · {{ KIND_LABEL[shown.kind] }}</figcaption>
        </figure>
      </div>

      <h3 class="mt-5 text-[20px] leading-7 font-semibold" :class="shown.percent === null ? 'text-fg' : toneOf(shown.percent)">{{ said.title }}</h3>
      <p class="tnum mt-1 text-small text-fg-2">{{ said.text }}</p>

      <SkeletonRegion v-if="!detail && !error" label="Loading the days…">
        <div class="-mx-5 mt-5 border-t border-line px-5 pt-5">
          <span class="bone block h-5 w-56 max-w-full" />
          <span class="bone mt-3 block h-[150px] rounded-md" />
        </div>
      </SkeletonRegion>
      <div v-else-if="error" class="-mx-5 mt-5 flex items-center gap-3 border-t border-line px-5 pt-5" role="alert">
        <p class="text-small text-bad">Couldn't load the days</p>
        <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="load">Try again</button>
      </div>
      <template v-else-if="detail">
        <div v-if="detail.days.length" class="-mx-5 mt-5 border-t border-line px-5 pt-5"><ViewsByDay :days="detail.days" :changed-at="shown.changedAt" /></div>

        <section v-if="detail.earlier.length" class="-mx-5 mt-5 border-t border-line px-5 pt-5" aria-labelledby="earlier-h">
          <h3 id="earlier-h" class="text-small font-semibold">Earlier thumbnails</h3>
          <p v-if="putError" role="alert" class="notice notice-bad mt-3">{{ putError }}</p>
          <ul class="mt-2">
            <li v-for="e in detail.earlier" :key="e.id" class="flex min-h-[56px] items-center gap-3 py-1.5">
              <ThumbnailPicture :change="{ id: e.id, hasBefore: true, hasAfter: false }" side="before" class="h-9 w-16 shrink-0 rounded-sm" />
              <p v-if="asking === e.id" class="min-w-0 flex-1 text-small">Change it on Facebook now?</p>
              <p v-else class="min-w-0 flex-1 text-small">
                {{ kindOf(e.kind) }} <span class="tnum text-cap text-fg-3 max-md:block md:ml-2">{{ e.from ? `${dayOf(e.from)} to ${dayOf(e.to)}` : `Until ${dayOf(e.to)}` }}</span>
              </p>
              <template v-if="asking === e.id">
                <button v-if="!putting" type="button" class="btn btn-ghost max-md:h-[44px]" @click="asking = null">Cancel</button>
                <button type="button" class="btn btn-primary max-md:h-[44px]" :disabled="putting" @click="putBack(e.id)">{{ putting ? "Putting it back…" : "Put it back" }}</button>
              </template>
              <button v-else type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="putting" @click="asking = e.id">Put it back</button>
            </li>
          </ul>
        </section>
      </template>
    </template>
  </Drawer>
</template>
