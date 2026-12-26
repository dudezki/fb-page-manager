<script setup lang="ts">
import type { AlsoYouTube } from "../composables/useAlsoYouTube";
import YouTubeIcon from "./YouTubeIcon.vue";

/** In a thumbnail drawer's bottom bar: the same picture for the video's YouTube copy (Figma 88). Nothing when it isn't there. */
defineProps<{ also: AlsoYouTube; disabled?: boolean }>();
</script>

<template>
  <div v-if="also.failed" class="flex min-w-0 items-center gap-x-3 text-small max-md:basis-full">
    <p role="alert" class="min-w-0 flex-1 text-bad">On Facebook. {{ also.failed }}</p>
    <RouterLink v-if="also.state === 'reconnect' && also.video" :to="`/settings/pages/${also.video.pageId}#youtube`" class="shrink-0 font-medium text-accent hover:underline">Reconnect</RouterLink>
    <button v-else type="button" class="btn btn-ghost shrink-0" :disabled="also.sending" @click="also.retry()">{{ also.sending ? "Sending…" : "Try again" }}</button>
  </div>
  <label
    v-else-if="also.state === 'ready'"
    class="flex shrink-0 cursor-pointer items-center gap-2 text-small text-fg max-md:order-first max-md:min-h-[44px] max-md:basis-full"
    :class="{ 'cursor-default opacity-60': disabled }"
  >
    <input type="checkbox" class="size-[18px] shrink-0 accent-[var(--color-accent)]" :checked="also.ticked" :disabled="disabled" @change="also.tick(($event.target as HTMLInputElement).checked)" />
    <YouTubeIcon />
    Also change it on YouTube
  </label>
  <p v-else-if="also.state === 'waiting'" class="flex items-center text-small text-fg-2 max-md:order-first max-md:min-h-[44px] max-md:basis-full">YouTube: once the video is up there</p>
  <p v-else-if="also.state === 'reconnect'" class="flex items-center gap-x-3 text-small text-fg-2 max-md:order-first max-md:min-h-[44px] max-md:basis-full">
    YouTube is disconnected.
    <RouterLink v-if="also.video" :to="`/settings/pages/${also.video.pageId}#youtube`" class="font-medium text-accent hover:underline">Reconnect</RouterLink>
  </p>
</template>
