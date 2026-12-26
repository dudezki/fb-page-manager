<script setup lang="ts">
import { computed } from "vue";
import type { ListedPage } from "../api";
import { useLiveStore } from "../stores/live";
import CountBadge from "./CountBadge.vue";
import PageAvatar from "./PageAvatar.vue";
import PageStats from "./PageStats.vue";

/**
 * What one Page's row holds in the Page menu and the phone's Page sheet (Figma 91): its picture, its name over its
 * audience, and what waits on it in two fixed columns, comments then messages. An empty column stays empty, so a
 * count appearing or growing never moves anything. The row itself (the button) belongs to the list around it.
 */
const props = defineProps<{ page: ListedPage; sheet?: boolean; ring: string }>();
const live = useLiveStore();
const waiting = computed(() => {
  const { comment, message } = live.of(props.page.id);
  return [
    { kind: "comment", n: comment, label: `${comment} ${comment === 1 ? "comment" : "comments"} to answer` },
    { kind: "message", n: message, label: `${message} ${message === 1 ? "chat" : "chats"} waiting` },
  ];
});
</script>

<template>
  <PageAvatar :page="page" :size="sheet ? 36 : 32" :ring="ring" />
  <span class="min-w-0 flex-1">
    <span class="block truncate font-medium text-fg" :class="sheet ? 'text-body' : 'text-small'">{{ page.name }}</span>
    <PageStats :page="page" aligned class="mt-0.5" />
  </span>
  <span class="flex shrink-0">
    <span v-for="w in waiting" :key="w.kind" class="grid place-items-center" :class="sheet ? 'h-9 w-11' : 'h-[30px] w-[76px]'">
      <CountBadge v-if="w.n" :n="w.n" :label="w.label" />
    </span>
  </span>
</template>
