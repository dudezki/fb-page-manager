<script setup lang="ts">
import { computed } from "vue";
import type { ListedPage } from "../api";
import { num } from "../format";
import { useAppStore } from "../stores/app";
import FacebookIcon from "./FacebookIcon.vue";
import YouTubeIcon from "./YouTubeIcon.vue";

/**
 * A Page's audience on one line: Facebook followers, then YouTube subscribers, each behind its mark (Figma 91).
 * The YouTube mark is red with a connected channel and grey without one or when it must be reconnected.
 * `aligned`: Facebook's number keeps a fixed slot, so the YouTube marks line up down a list.
 */
const props = defineProps<{ page: ListedPage; aligned?: boolean }>();
const store = useAppStore();
// Only the super admin of a workspace with YouTube on is told about channels. For anyone else a grey mark would wrongly say "no channel".
const showsYouTube = computed(() => store.isOwner && !!store.me?.app.youtube);
const many = (n: number, one: string, more: string) => `${num(n)} ${n === 1 ? one : more}`;
/** The same line in words, for screen readers. */
const words = computed(() => {
  const p = props.page;
  const facebook = p.needsReconnect ? "Facebook needs reconnecting" : p.followers === null ? null : many(p.followers, "Facebook follower", "Facebook followers");
  const c = p.youtube;
  const youtube = !showsYouTube.value
    ? null
    : !c
      ? "No YouTube channel"
      : c.needsReconnect
        ? "YouTube needs reconnecting"
        : c.subscribers === null
          ? "YouTube channel connected"
          : many(c.subscribers, "YouTube subscriber", "YouTube subscribers");
  return [facebook, youtube].filter(Boolean).join(", ");
});
</script>

<template>
  <span class="tnum flex min-w-0 items-center gap-3 overflow-hidden text-cap whitespace-nowrap text-fg-3">
    <span class="flex shrink-0 items-center gap-[5px]" :class="{ 'min-w-[58px]': aligned }" aria-hidden="true">
      <FacebookIcon :class="{ 'opacity-45': page.needsReconnect }" />
      <span v-if="page.needsReconnect" class="text-warn">Reconnect</span>
      <span v-else-if="page.followers !== null">{{ num(page.followers) }}</span>
    </span>
    <span v-if="showsYouTube" class="flex shrink-0 items-center gap-[5px]" aria-hidden="true">
      <YouTubeIcon :width="16" :off="!page.youtube || page.youtube.needsReconnect" />
      <span v-if="page.youtube?.needsReconnect" class="text-warn">Reconnect</span>
      <span v-else-if="page.youtube && page.youtube.subscribers !== null">{{ num(page.youtube.subscribers) }}</span>
    </span>
    <span class="sr-only">{{ words }}</span>
  </span>
</template>
