<script setup lang="ts">
import type { Post } from "../api";
import { duration, num } from "../format";
import Icon from "./Icon.vue";

/** A compact list of Facebook posts: thumbnail, title, format/date/length, views, link out. */
defineProps<{ posts: Post[]; empty: string }>();
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
</script>

<template>
  <p v-if="!posts.length" class="py-6 text-center text-small text-fg-3">{{ empty }}</p>
  <ul v-else class="divide-y divide-line">
    <li v-for="p in posts" :key="p.id" class="flex items-center gap-3 py-2.5">
      <img v-if="p.thumbnail_url" :src="p.thumbnail_url" alt="" class="size-10 shrink-0 rounded-sm object-cover" loading="lazy" />
      <span v-else class="grid size-10 shrink-0 place-items-center rounded-sm bg-raised text-fg-3"><Icon name="film" /></span>
      <div class="min-w-0 flex-1">
        <p class="truncate text-body font-medium">{{ p.title || p.caption?.split("\n")[0] || "Untitled" }}</p>
        <p class="truncate text-cap text-fg-3">{{ p.format === "reel" ? "Reel" : "Video" }} · <time :datetime="p.published_at">{{ day(p.published_at) }}</time> · {{ duration(p.duration_sec) }}</p>
      </div>
      <div class="tnum shrink-0 text-right">
        <p class="text-body font-medium">{{ p.views === null ? "—" : num(p.views) }}</p>
        <p class="text-cap text-fg-3">views</p>
      </div>
      <a v-if="p.permalink" :href="p.permalink" target="_blank" rel="noopener noreferrer" class="btn btn-ghost shrink-0 px-2" aria-label="Open on Facebook">
        <Icon name="arrow-up-right" />
      </a>
    </li>
  </ul>
</template>
