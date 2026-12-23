<script setup lang="ts">
import Icon from "../Icon.vue";

/** An empty, failed or refused screen: one line and one action. */
defineProps<{ text: string; bad?: boolean }>();
</script>

<template>
  <div class="flex flex-col items-start gap-3 px-4 py-8 md:px-6" :role="bad ? 'alert' : undefined">
    <p class="flex items-center gap-2 text-body" :class="bad ? 'text-bad' : 'text-fg-2'"><Icon v-if="bad" name="alert" />{{ text }}</p>
    <slot />
  </div>
</template>
