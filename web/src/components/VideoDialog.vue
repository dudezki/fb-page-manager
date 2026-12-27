<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import VideoPlayer from "./VideoPlayer.vue";

/**
 * A video from the list view, played in a dialog because the list's thumbnail is too small to watch (Figma 55).
 * The browser's own dialog keeps focus inside and closes on Escape; a click on the backdrop closes it too.
 * On phones it sits at the bottom of the screen as a sheet.
 */
defineProps<{ pageId: string; videoId: string; label: string; lengthSec: number | null; thumbnail: string | null; tall?: boolean; startAt?: number; load?: (signal: AbortSignal) => Promise<{ url: string }> }>();
const emit = defineEmits<{ close: [] }>();
const el = ref<HTMLDialogElement | null>(null);
// The dialog takes the video's own shape, so nothing shows beside it: the thumbnail's shape until the video's is known
// (they can differ), as wide as fits while the whole video stays on screen.
const ratio = ref(9 / 16);
let fromVideo = false;
function shape(w: number, h: number, video = false) {
  if (!w || !h || (fromVideo && !video)) return;
  fromVideo ||= video;
  ratio.value = w / h;
}
const fit = computed(() => `calc((100dvh - 120px) * ${ratio.value.toFixed(4)})`);
onMounted(() => el.value?.showModal());
</script>

<template>
  <dialog
    ref="el"
    class="m-auto w-(--w) overflow-hidden rounded-lg border border-line-strong bg-raised p-0 text-fg shadow-2xl backdrop:bg-black/60 max-md:mb-0 max-md:w-full max-md:max-w-none max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:pb-[env(safe-area-inset-bottom)]"
    :aria-label="label"
    :style="{ '--w': `min(calc(100vw - 32px), 960px, ${fit})` }"
    @close="emit('close')"
    @click="$event.target === el && el?.close()"
  >
    <header class="flex h-11 items-center gap-2 pr-1.5 pl-4 max-md:h-[48px]">
      <h2 class="min-w-0 flex-1 truncate text-body font-medium">{{ label }}</h2>
      <button type="button" class="grid size-8 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg max-md:size-[44px]" aria-label="Close" @click="el?.close()">
        <Icon name="x" />
      </button>
    </header>
    <div class="relative mx-auto bg-black" :style="{ aspectRatio: ratio, width: `min(100%, ${fit})` }">
      <img
        v-if="thumbnail"
        :src="thumbnail"
        alt=""
        class="absolute inset-0 size-full object-cover"
        @load="shape(($event.target as HTMLImageElement).naturalWidth, ($event.target as HTMLImageElement).naturalHeight)"
      />
      <VideoPlayer :page-id="pageId" :video-id="videoId" :label="label" :length-sec="lengthSec" :start-at="startAt ?? 0" :load="load" current autoplay :float="tall === undefined ? undefined : { tall, thumbnail }" @size="(w, h) => shape(w, h, true)" @floated="el?.close()" />
    </div>
  </dialog>
</template>
