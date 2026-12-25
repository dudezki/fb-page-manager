<script setup lang="ts">
import { reactive } from "vue";
import type { useYouTubeCopy } from "../composables/useYouTubeCopy";
import { TITLE_MAX } from "../lib/youtubeApi";
import Switch from "./Switch.vue";
import YouTubeChoicesFields from "./YouTubeChoicesFields.vue";

/** On a movie's page, under "When to post": whether it also goes to the Page's YouTube channel, and as what. */
const props = defineProps<{ copy: ReturnType<typeof useYouTubeCopy>; pageId: string }>();
const c = reactive(props.copy);
</script>

<template>
  <section v-if="c.twin || c.error" class="panel p-4" aria-labelledby="yt-h">
    <div class="flex items-center gap-3">
      <div class="min-w-0 flex-1">
        <h2 id="yt-h" class="text-section font-semibold">Also post to YouTube</h2>
        <p v-if="c.twin" class="truncate text-cap text-fg-3">{{ c.twin.title }}</p>
      </div>
      <Switch v-if="c.twin && !c.twin.needsReconnect" :on="c.on" :label="`Also post to ${c.twin.title} on YouTube`" @change="c.choose({ on: $event })" />
    </div>
    <p v-if="c.error" role="alert" class="mt-2 text-small text-bad">
      Couldn't check the channel, so this movie goes to Facebook only. <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" @click="c.load()">Try again</button>
    </p>
    <p v-else-if="c.twin?.needsReconnect" class="mt-2 text-small text-warn">
      YouTube needs to be connected again.
      <RouterLink :to="{ name: 'settings-page', params: { pageId }, hash: '#youtube' }" class="font-medium underline">Open settings</RouterLink>
    </p>
    <div v-else-if="c.on" class="mt-3 grid gap-3">
      <label class="block"><span class="label">YouTube title</span><input v-model="c.title" class="field" autocomplete="off" :maxlength="TITLE_MAX * 2" /></label>
      <label class="block"><span class="label">YouTube description</span><textarea v-model="c.description" rows="4" class="field resize-y" /></label>
      <YouTubeChoicesFields :choices="c.choices" @change="c.choose({ choices: $event })" />
    </div>
  </section>
</template>
