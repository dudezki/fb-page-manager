<script setup lang="ts">
/** The video is on the Page's YouTube channel too: YouTube's own mark, which opens it there. */
defineProps<{ url: string; label: string; chip?: boolean }>();
</script>

<template>
  <!-- On phones the mark stays small but the area to press is 44px tall. -->
  <a
    :href="url"
    target="_blank"
    rel="noopener noreferrer"
    class="relative inline-flex items-center gap-1.5 text-cap text-fg hover:underline max-md:after:absolute max-md:after:inset-x-0 max-md:after:content-['']"
    :class="chip ? 'h-8 rounded-md border border-line-strong bg-app/85 px-2 hover:bg-hover max-md:h-7 max-md:px-1.5 max-md:after:-inset-y-2' : 'align-bottom max-md:after:-inset-y-3.5'"
    :aria-label="`Watch on YouTube: ${label}`"
  >
    <svg width="18" height="13" viewBox="0 0 18 13" aria-hidden="true" class="shrink-0">
      <rect width="18" height="13" rx="3.5" fill="#f00" />
      <path d="M7.2 3.7v5.6L12 6.5z" fill="#fff" />
    </svg>
    YouTube
  </a>
</template>
