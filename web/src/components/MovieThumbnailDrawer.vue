<script setup lang="ts">
import { computed } from "vue";
import { api, mediaUrl, movieArtworkUrl, type Batch, type Preflight } from "../api";
import ArtworkDrawer, { type ArtworkHost } from "./ArtworkDrawer.vue";

/**
 * AI artwork as the thumbnail of a movie that isn't on Facebook yet, saved as one JPEG and sent with the post.
 * Frames, images and words are ThumbnailMaker's job.
 */
const props = defineProps<{ batch: Batch; open: boolean; videoSrc?: string | null }>();
const emit = defineEmits<{ close: []; saved: [r: { batch: Batch; preflight: Preflight }] }>();

const host = computed<ArtworkHost>(() => {
  const id = props.batch.id;
  return {
    list: () => api.movieArtwork(id),
    generate: (body, signal) => api.generateMovieArtwork(id, body, signal),
    remove: (a) => api.deleteMovieArtwork(id, a),
    src: (a) => movieArtworkUrl(id, a),
    use: async (a, jpeg) => emit("saved", await api.setMovieThumbnail(id, { jpeg, source: "artwork", artworkId: a.id })),
  };
});
</script>

<template>
  <ArtworkDrawer
    :open="open"
    :subtitle="batch.title"
    :page-id="batch.pageId"
    :kind="batch.format"
    :host="host"
    :cover="batch.thumbPath ? mediaUrl(batch, 'thumbnail') : null"
    :video-src="videoSrc"
    use-label="Use as thumbnail"
    using-label="Saving…"
    @close="emit('close')"
  >
    <template v-if="!batch.pageId" #intro>
      <p class="mb-4 rounded-md bg-hover px-3 py-2 text-small text-fg-2">Choose the Facebook Page for this movie first; artwork counts toward that Page's daily limit.</p>
    </template>
  </ArtworkDrawer>
</template>
