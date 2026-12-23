<script setup lang="ts">
import type { Page } from "../api";
import Avatar from "./Avatar.vue";

/** A Page's picture, with a yellow dot when the Page needs its owner: it must be reconnected (Figma 49). The words sit beside it. */
defineProps<{ page: Page; size: number; ring?: string }>();
</script>

<template>
  <span class="relative shrink-0">
    <Avatar :name="page.name" :src="page.pictureUrl" :size="size" />
    <span v-if="page.needsReconnect" aria-hidden="true" class="absolute right-0 bottom-0 size-2.5 rounded-full bg-warn ring-2" :class="ring ?? 'ring-sidebar'" />
  </span>
</template>
