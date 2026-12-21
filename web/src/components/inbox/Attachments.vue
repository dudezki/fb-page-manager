<script setup lang="ts">
import { reactive } from "vue";
import type { InboxAttachment } from "../../lib/inboxApi";
import Icon from "../Icon.vue";

/**
 * Media sent in a message or comment. Photos and stickers show inline; videos, voice notes and files open on
 * Facebook's servers in a new tab. Facebook's links expire, so a broken one says so instead of showing an empty box.
 */
const props = defineProps<{ items: InboxAttachment[]; align?: "start" | "end" }>();
const broken = reactive(new Set<number>());

const label = (a: InboxAttachment) =>
  a.kind === "video" ? "Video" : a.kind === "audio" ? "Voice message" : a.kind === "sticker" ? "Sticker" : a.kind === "image" ? "Photo" : (a.name ?? "File");
/** Keeps the photo's shape while it loads, so the conversation doesn't jump. */
const ratio = (a: InboxAttachment) => (a.width && a.height ? `${a.width} / ${a.height}` : undefined);
</script>

<template>
  <div class="flex max-w-[min(75%,560px)] flex-wrap gap-1.5" :class="props.align === 'end' ? 'justify-end' : ''">
    <template v-for="(a, n) in items" :key="n">
      <p v-if="broken.has(n)" class="rounded-lg border border-line px-3 py-2 text-cap text-fg-3">{{ label(a) }} no longer loads · Refresh the Inbox</p>

      <a
        v-else-if="a.kind === 'image' || a.kind === 'sticker'"
        :href="a.url"
        target="_blank"
        rel="noopener noreferrer"
        class="block overflow-hidden rounded-lg"
        :class="a.kind === 'sticker' ? 'w-24' : 'w-[min(100%,280px)] bg-raised'"
        :aria-label="`Open ${label(a).toLowerCase()} in a new tab`"
      >
        <img
          :src="a.kind === 'image' ? a.previewUrl || a.url : a.url"
          alt=""
          loading="lazy"
          referrerpolicy="no-referrer"
          class="block w-full object-cover"
          :style="{ aspectRatio: a.kind === 'image' ? ratio(a) : undefined }"
          @error="broken.add(n)"
        />
      </a>

      <a
        v-else-if="a.kind === 'video' && a.previewUrl"
        :href="a.url"
        target="_blank"
        rel="noopener noreferrer"
        class="relative block w-[min(100%,280px)] overflow-hidden rounded-lg bg-raised"
        aria-label="Play video in a new tab"
      >
        <img :src="a.previewUrl" alt="" loading="lazy" referrerpolicy="no-referrer" class="block w-full object-cover" :style="{ aspectRatio: ratio(a) }" @error="broken.add(n)" />
        <span class="absolute inset-0 grid place-items-center"><span class="grid size-11 place-items-center rounded-full bg-app/80 text-fg"><Icon name="play" /></span></span>
      </a>

      <a
        v-else
        :href="a.url"
        target="_blank"
        rel="noopener noreferrer"
        class="flex min-h-11 max-w-full items-center gap-2 rounded-lg bg-raised px-3 py-2 text-small hover:text-accent"
      >
        <Icon :name="a.kind === 'video' || a.kind === 'audio' ? 'play' : 'download'" :size="16" class="shrink-0" />
        <span class="truncate">{{ label(a) }}</span>
        <Icon name="arrow-up-right" :size="14" class="shrink-0 text-fg-3" />
      </a>
    </template>
  </div>
</template>
