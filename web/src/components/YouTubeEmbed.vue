<script setup lang="ts">
/**
 * YouTube's own player for one video, started by a press on Play. It fills its parent, which must be positioned.
 * The privacy-enhanced address sets no cookies until the video plays. The page's address isn't passed on: YouTube
 * gets the site's origin only, which its player needs.
 */
defineProps<{ videoId: string; label: string }>();
</script>

<template>
  <iframe
    class="absolute inset-0 size-full border-0 bg-black"
    :src="`https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=1&playsinline=1&rel=0`"
    :title="`YouTube player: ${label}`"
    allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
    allowfullscreen
    referrerpolicy="strict-origin-when-cross-origin"
  />
</template>
