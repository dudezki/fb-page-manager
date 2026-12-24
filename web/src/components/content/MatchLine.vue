<script setup lang="ts">
import { computed } from "vue";
import { excerpt, wordsOf } from "../../lib/search";

/** One line under a search result's title: where its text has the word (Figma 79). Nothing when the title shows it. */
const props = defineProps<{ query: string; title: string; text: string | null | undefined }>();
const found = computed(() => excerpt(wordsOf(props.query), props.title, props.text));
</script>

<template>
  <p v-if="found" class="mt-0.5 truncate text-cap text-fg-2">
    {{ found.before }}<mark class="bg-transparent font-semibold text-fg">{{ found.hit }}</mark>{{ found.after }}
  </p>
</template>
