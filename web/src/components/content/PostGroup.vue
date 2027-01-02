<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import type { Batch } from "../../api";
import { when } from "../../format";
import { PLACE_NAME, type MovieState, type Place, type PlaceState } from "../../lib/todoApi";
import FacebookIcon from "../FacebookIcon.vue";
import Icon from "../Icon.vue";
import InstagramIcon from "../InstagramIcon.vue";
import YouTubeIcon from "../YouTubeIcon.vue";

/**
 * A row's Post buttons (Figma 110 A and B): one group, one button per platform the movie can go to, and "All" while
 * more than one is still open. A button shows where the movie stands there; pressing it asks the server first.
 */
const props = defineProps<{ movie: Batch; state: MovieState; /** The button whose answer is open. */ open: Place | "all" | null }>();
const emit = defineEmits<{ press: [target: Place | "all", el: HTMLElement] }>();

/** "All" is for a movie with more than one place left to go; with one, that place's own button says it. */
const all = computed(() => props.state.places.filter((p) => p.mark === "go").length > 1);
const label = (p: PlaceState) =>
  `${PLACE_NAME[p.place]}: ${
    { go: p.failed ? "the last try failed. Check and try again" : "not there. Check, then post", done: "already there", maybe: "looks posted. Decide", sending: "on its way. Open the movie", later: `goes up ${when(p.at)}. Open the movie` }[p.mark]
  }`;
const CELL = "relative grid h-8 w-9 place-items-center outline-offset-[-2px] hover:bg-hover max-md:h-[44px] max-md:w-11";
const press = (target: Place | "all", e: Event) => emit("press", target, e.currentTarget as HTMLElement);
</script>

<template>
  <div role="group" :aria-label="`Post “${movie.title}”`" class="relative z-10 inline-flex divide-x divide-line-strong overflow-hidden rounded-md border border-line-strong bg-app">
    <button v-if="all" type="button" class="h-8 px-2.5 text-cap font-medium text-fg outline-offset-[-2px] hover:bg-hover" :class="{ 'bg-hover': open === 'all' }" :aria-expanded="open === 'all'" title="Post everywhere it isn’t yet" @click="press('all', $event)">
      All
    </button>
    <template v-for="p in state.places" :key="p.place">
      <!-- On its way, or with a time: its page shows how it stands and can stop it. -->
      <RouterLink v-if="p.mark === 'sending' || p.mark === 'later'" :to="{ name: 'batch', params: { id: movie.id } }" :class="CELL" :aria-label="label(p)" :title="label(p)">
        <span v-if="p.mark === 'sending'" class="spinner" aria-hidden="true" />
        <Icon v-else name="clock" :size="15" class="text-fg-2" />
      </RouterLink>
      <button v-else type="button" :class="[CELL, { 'bg-hover': open === p.place }]" :aria-label="label(p)" :aria-expanded="open === p.place" :title="label(p)" @click="press(p.place, $event)">
        <span :class="{ 'opacity-40': p.mark === 'done' }"><FacebookIcon v-if="p.place === 'facebook'" /><YouTubeIcon v-else-if="p.place === 'youtube'" :width="17" /><InstagramIcon v-else :size="15" /></span>
        <!-- The mark is for what differs from "not there". -->
        <span v-if="p.mark === 'done'" class="absolute right-0.5 bottom-0.5 grid size-3 place-items-center rounded-full bg-ok text-app"><Icon name="check" :size="9" /></span>
        <span v-else-if="p.mark === 'maybe' || p.failed" class="absolute right-1 bottom-1 size-2 rounded-full" :class="p.failed ? 'bg-bad' : 'bg-warn'" />
      </button>
    </template>
  </div>
</template>
