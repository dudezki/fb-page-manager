<script setup lang="ts">
import { RouterLink } from "vue-router";
import { useAppStore } from "../stores/app";
import EmptyState from "./EmptyState.vue";

/** What every screen shows a person who has no Page. Waits until the Pages have loaded, so it never flashes. */
const store = useAppStore();
</script>

<template>
  <EmptyState v-if="store.batchesLoaded && store.isOwner" graphic="connect" title="Connect your first Page" text="Its posts, messages and numbers show up here.">
    <RouterLink :to="{ name: 'settings-connect' }" class="btn btn-secondary max-md:h-11">Connect a Page</RouterLink>
  </EmptyState>
  <EmptyState v-else-if="store.batchesLoaded" graphic="connect" title="You’re not on a Page yet" text="Ask the super admin to add you to one." />
</template>
