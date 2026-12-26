<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import YouTubeEmbed from "./YouTubeEmbed.vue";

/**
 * A YouTube video played in a dialog, where its thumbnail in the list is too small to watch: the same dialog as a
 * Facebook video's (VideoDialog), with YouTube's player in it. It takes the video's own shape; on phones it is a
 * sheet at the bottom. The browser's dialog keeps focus inside and closes on Escape or a click on the backdrop.
 */
const props = defineProps<{ videoId: string; label: string; aspect: number; url: string }>();
const emit = defineEmits<{ close: [] }>();
const el = ref<HTMLDialogElement | null>(null);
const fit = computed(() => `calc((100dvh - 120px) * ${props.aspect.toFixed(4)})`);
onMounted(() => el.value?.showModal());
</script>

<template>
  <dialog
    ref="el"
    class="m-auto w-(--w) overflow-hidden rounded-lg border border-line-strong bg-raised p-0 text-fg shadow-2xl backdrop:bg-black/60 max-md:mb-0 max-md:w-full max-md:max-w-none max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:pb-[env(safe-area-inset-bottom)]"
    :aria-label="label"
    :style="{ '--w': `min(calc(100vw - 32px), 960px, max(280px, ${fit}))` }"
    @close="emit('close')"
    @click="$event.target === el && el?.close()"
  >
    <header class="flex h-11 items-center gap-2 pr-1.5 pl-4 max-md:h-[48px]">
      <h2 class="min-w-0 flex-1 truncate text-body font-medium">{{ label }}</h2>
      <a :href="url" target="_blank" rel="noopener noreferrer" class="grid size-8 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg max-md:size-[44px]" aria-label="Open on YouTube" title="Open on YouTube">
        <Icon name="arrow-up-right" />
      </a>
      <button type="button" class="grid size-8 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg max-md:size-[44px]" aria-label="Close" @click="el?.close()">
        <Icon name="x" />
      </button>
    </header>
    <div class="relative mx-auto bg-black" :style="{ aspectRatio: aspect, width: `min(100%, ${fit})` }">
      <YouTubeEmbed :video-id="videoId" :label="label" />
    </div>
  </dialog>
</template>
