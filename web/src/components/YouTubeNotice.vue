<script setup lang="ts">
/**
 * What YouTube's API terms (9.1) want shown where the person approves an upload, word for word: change it only when
 * their text changes.
 */
const terms = window.matchMedia("(max-width: 767px)").matches ? "http://m.youtube.com/terms" : "https://www.youtube.com/t/terms";
</script>

<template>
  <p class="text-cap text-fg-3">
    By clicking 'upload,' you certify that the content you are uploading complies with the YouTube Terms of Service (including the YouTube Community
    Guidelines) at <a :href="terms" target="_blank" rel="noopener noreferrer" class="wrap-anywhere text-accent hover:underline">{{ terms }}</a
    >. Please be sure not to violate others' copyright or privacy rights.
  </p>
</template>
