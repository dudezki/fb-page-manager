<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import type { CalendarItem } from "../lib/calendarApi";
import { useAppStore } from "../stores/app";

/** A calendar entry as a link to its own page. Contributors can't open photo posts here: a posted one opens on Facebook, a scheduled one is plain text. */
const props = defineProps<{ item: CalendarItem }>();
const store = useAppStore();
const to = computed(() => (props.item.kind === "movie" ? `/content/movies/${encodeURIComponent(props.item.id)}` : store.isOwner ? `/content/posts/${props.item.id}` : null));
</script>

<template>
  <RouterLink v-if="to" :to="to"><slot /></RouterLink>
  <a v-else-if="item.permalink" :href="item.permalink" target="_blank" rel="noopener noreferrer"><slot /></a>
  <span v-else><slot /></span>
</template>
