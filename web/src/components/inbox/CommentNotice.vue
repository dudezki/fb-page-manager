<script setup lang="ts">
import { ref } from "vue";
import type { ChatComment } from "../../lib/inboxApi";
import Icon from "../Icon.vue";
import Attachments from "./Attachments.vue";

/** Stands in for Facebook's own notice in a chat it opened because of a comment: the post, and what the comment had attached. */
defineProps<{ comment: ChatComment; first: string; at: string }>();
const broken = ref(false);
</script>

<template>
  <div class="flex flex-col items-start">
    <a :href="comment.url" target="_blank" rel="noopener noreferrer" class="group flex max-w-[min(100%,560px)] items-center gap-3 rounded-lg border border-line p-2 pr-3 hover:bg-raised">
      <img v-if="comment.post?.picture && !broken" :src="comment.post.picture" alt="" referrerpolicy="no-referrer" class="size-14 shrink-0 rounded bg-raised object-cover" @error="broken = true" />
      <span class="min-w-0 max-md:min-h-[44px]">
        <span class="line-clamp-1 text-body">{{ comment.post ? comment.post.message || "Post without text" : `${first} commented on your post` }}</span>
        <span class="flex items-center gap-1 text-cap text-fg-2 group-hover:text-fg">See comment on Facebook <Icon name="arrow-up-right" :size="14" /></span>
      </span>
    </a>
    <Attachments v-if="comment.attachments.length" :items="comment.attachments" class="mt-1.5" />
    <span class="mt-1 text-cap text-fg-3">{{ comment.post ? `${first} commented on this post` : "Chat opened by Facebook" }} · {{ at }}</span>
  </div>
</template>
