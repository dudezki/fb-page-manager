<script setup lang="ts">
import { reactive, useId } from "vue";
import type { useInstagramCopy } from "../composables/useInstagramCopy";
import type { useYouTubeCopy } from "../composables/useYouTubeCopy";
import FacebookIcon from "./FacebookIcon.vue";
import Icon from "./Icon.vue";
import InstagramIcon from "./InstagramIcon.vue";
import YouTubeIcon from "./YouTubeIcon.vue";

/**
 * Where a movie goes, at the top of its words (Figma 107): Facebook always, and the Page's YouTube channel and Instagram
 * account when it has them. Nothing here when the Page has neither.
 */
const props = defineProps<{ youtube: ReturnType<typeof useYouTubeCopy>; instagram: ReturnType<typeof useInstagramCopy>; pageId: string }>();
const y = reactive(props.youtube);
const g = reactive(props.instagram);
const id = useId();
const pill = "flex h-7 items-center gap-1.5 rounded-md border border-line-strong px-2 text-small font-medium max-md:h-[44px] max-md:px-3 max-md:text-body";
const on = "bg-raised text-fg";
const off = "text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-fg-2";
</script>

<template>
  <div v-if="y.twin || y.error || g.account" class="min-w-0">
    <p :id="`${id}-l`" class="label">Post to</p>
    <div role="group" :aria-labelledby="`${id}-l`" class="flex flex-wrap gap-1.5">
      <span :class="[pill, on]"><FacebookIcon /> Facebook <Icon name="check" :size="14" class="text-fg-2" /><span class="sr-only">, always</span></span>
      <button v-if="y.twin" type="button" :class="[pill, y.on ? on : off]" :aria-pressed="y.on" :title="y.twin.title" :disabled="y.twin.needsReconnect" @click="y.choose({ on: !y.on })">
        <YouTubeIcon :width="16" :off="!y.on" /> YouTube <Icon v-if="y.on" name="check" :size="14" class="text-fg-2" /><span class="sr-only">, {{ y.twin.title }}</span>
      </button>
      <button v-if="g.account" type="button" :class="[pill, g.active ? on : off]" :aria-pressed="g.active" :title="`@${g.account.username}`" :disabled="!!g.reason || g.account.needsReconnect" @click="g.choose({ on: !g.on })">
        <InstagramIcon :off="!g.active" /> Instagram <Icon v-if="g.active" name="check" :size="14" class="text-fg-2" /><span class="sr-only">, @{{ g.account.username }}, as a Reel</span>
      </button>
    </div>
    <p v-if="y.error" role="alert" class="mt-2 text-small text-bad">
      Couldn't check the YouTube channel, so this movie doesn't go there. <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="y.load()">Try again</button>
    </p>
    <p v-else-if="y.twin?.needsReconnect" class="mt-2 text-small text-warn">
      YouTube needs to be connected again.
      <RouterLink :to="{ name: 'settings-page', params: { pageId }, hash: '#youtube' }" class="font-medium underline">Open settings</RouterLink>
    </p>
    <p v-if="g.account?.needsReconnect" class="mt-2 text-small text-warn">
      The Page needs to be reconnected before it can post to Instagram.
      <RouterLink :to="{ name: 'settings-page', params: { pageId }, hash: '#instagram' }" class="font-medium underline">Open settings</RouterLink>
    </p>
    <p v-else-if="g.account && g.reason" class="mt-2 text-small text-fg-2">{{ g.reason }}</p>
  </div>
</template>
