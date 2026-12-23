<script setup lang="ts">
import { RouterLink } from "vue-router";
import { useAppStore } from "../stores/app";

/** Stands where an AI button would be when there is no key for it (Figma 70, D3). `to` completes "Add an AI key to …". */
defineProps<{ to: string }>();
const store = useAppStore();
</script>

<template>
  <div class="flex flex-col items-start gap-3 rounded-lg border border-line bg-surface px-4 py-3.5">
    <p class="text-body">{{ store.isOwner ? `Add an AI key to ${to}.` : "Ask the owner to add an AI key." }}</p>
    <!-- Settings has no phone layout, so the button is for larger screens. -->
    <RouterLink v-if="store.isOwner" :to="{ name: 'settings', hash: '#ai-keys' }" class="btn btn-secondary max-md:min-h-11">Add a key</RouterLink>
  </div>
</template>
