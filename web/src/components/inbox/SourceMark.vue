<script setup lang="ts">
import type { InboxThread } from "../../lib/inboxApi";
import FacebookIcon from "../FacebookIcon.vue";
import InstagramIcon from "../InstagramIcon.vue";
import YouTubeIcon from "../YouTubeIcon.vue";

/** The mark of where a comment came from. */
defineProps<{ source: InboxThread["source"] }>();
</script>

<template>
  <YouTubeIcon v-if="source === 'youtube'" :width="16" /><InstagramIcon v-else-if="source === 'instagram'" :size="16" /><FacebookIcon v-else />
</template>
