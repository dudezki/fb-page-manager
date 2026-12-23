<script setup lang="ts">
import { onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import VideoPlayer from "./VideoPlayer.vue";

/**
 * A video from the list view, played in a dialog because the list's thumbnail is too small to watch (Figma 55).
 * The browser's own dialog keeps focus inside and closes on Escape; a click on the backdrop closes it too.
 * On phones it sits at the bottom of the screen as a sheet.
 */
defineProps<{ pageId: string; videoId: string; label: string; lengthSec: number | null; thumbnail: string | null }>();
const emit = defineEmits<{ close: [] }>();
const el = ref<HTMLDialogElement | null>(null);
onMounted(() => el.value?.showModal());
</script>

<template>
  <dialog
    ref="el"
    class="m-auto w-[min(360px,calc(100vw-32px))] overflow-hidden rounded-lg border border-line-strong bg-raised p-0 text-fg shadow-2xl backdrop:bg-black/60 max-md:mb-0 max-md:w-full max-md:max-w-none max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:pb-[env(safe-area-inset-bottom)]"
    :aria-label="label"
    @close="emit('close')"
    @click="$event.target === el && el?.close()"
  >
    <header class="flex h-11 items-center gap-2 pr-1.5 pl-4 max-md:h-[48px]">
      <h2 class="min-w-0 flex-1 truncate text-body font-medium">{{ label }}</h2>
      <button type="button" class="grid size-8 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg max-md:size-[44px]" aria-label="Close" @click="el?.close()">
        <Icon name="x" />
      </button>
    </header>
    <div class="relative bg-black">
      <img v-if="thumbnail" :src="thumbnail" alt="" class="block max-h-[70dvh] min-h-48 w-full object-contain" />
      <div v-else class="aspect-video" />
      <VideoPlayer :page-id="pageId" :video-id="videoId" :label="label" :length-sec="lengthSec" current autoplay />
    </div>
  </dialog>
</template>
