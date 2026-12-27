<script setup lang="ts">
import { computed, reactive } from "vue";
import type { useInstagramCopy } from "../composables/useInstagramCopy";
import type { useYouTubeCopy } from "../composables/useYouTubeCopy";
import FacebookIcon from "./FacebookIcon.vue";
import InstagramCaption from "./InstagramCaption.vue";
import InstagramIcon from "./InstagramIcon.vue";
import MadeWithAi from "./MadeWithAi.vue";
import YouTubeChoicesFields from "./YouTubeChoicesFields.vue";
import YouTubeIcon from "./YouTubeIcon.vue";
import YouTubeWords from "./YouTubeWords.vue";

/**
 * Under a movie's words (Figma 107): one row per place it goes, saying whether that place gets the same words, and under
 * it only what that place alone has. Nothing here when the movie goes to Facebook only.
 */
const props = defineProps<{ youtube: ReturnType<typeof useYouTubeCopy>; instagram: ReturnType<typeof useInstagramCopy>; /** The movie's words are being written, YouTube's tags with them. */ writing?: boolean }>();
const y = reactive(props.youtube);
const g = reactive(props.instagram);
const w = reactive(props.youtube.words);
const youtubeOn = computed(() => y.on && !!y.twin && !y.twin.needsReconnect);
/** What of the shared words YouTube won't take, while it uses them. */
const unfit = computed(() => (w.own ? null : w.tooLong.title ? "Title too long" : w.tooLong.description ? "Caption too long" : null));
const row = "flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 text-small max-md:min-h-[44px]";
const link = "ml-auto shrink-0 font-medium text-accent hover:underline max-md:min-h-[44px]";
</script>

<template>
  <div v-if="youtubeOn || g.active" class="grid grid-cols-[minmax(0,1fr)] gap-4 border-t border-line pt-4">
    <p :class="row"><FacebookIcon /><span class="font-medium">Facebook</span><span class="text-fg-3">Same words</span></p>

    <section v-if="youtubeOn" class="grid grid-cols-[minmax(0,1fr)] gap-3" aria-labelledby="words-yt">
      <div :class="row">
        <YouTubeIcon :width="16" />
        <h3 id="words-yt" class="font-medium">YouTube</h3>
        <span :class="unfit ? 'text-bad' : 'text-fg-3'">{{ unfit ?? (w.own ? "Own words" : "Same words, plus") }}</span>
        <button type="button" :class="link" @click="w.setOwn(!w.own)">{{ w.own ? "Use the shared words" : "Own words" }}</button>
      </div>
      <YouTubeWords :words="youtube.words" :writing="writing && !w.own" />
      <YouTubeChoicesFields :choices="y.choices" @change="y.choose({ choices: $event })" />
    </section>

    <section v-if="g.active && g.account" class="grid grid-cols-[minmax(0,1fr)] gap-3" aria-labelledby="words-ig">
      <div :class="row">
        <InstagramIcon />
        <h3 id="words-ig" class="font-medium">Instagram</h3>
        <span class="min-w-0 truncate text-fg-3">{{ g.ownWords ? "Own caption" : "Same words" }} · as a Reel</span>
        <button type="button" :class="link" @click="g.setOwn(!g.ownWords)">{{ g.ownWords ? "Use the shared caption" : "Own words" }}</button>
      </div>
      <InstagramCaption v-if="g.ownWords" :words="instagram.words" />
      <MadeWithAi :value="g.aiGenerated" @change="g.choose({ aiGenerated: $event })">
        <p class="mt-1 text-cap text-fg-3"><template v-if="g.aiGenerated">Instagram shows its AI label. </template>{{ g.cover }}. The caption can't be changed after posting.</p>
      </MadeWithAi>
    </section>
  </div>
</template>
