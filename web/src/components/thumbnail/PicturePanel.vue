<script setup lang="ts">
import type { Design, Picture } from "../../lib/coverText";
import CoverPreview from "./CoverPreview.vue";
import FrameStrip from "./FrameStrip.vue";

/**
 * The live preview and what it is made from: a moment of the video, or an image.
 * Several roots on purpose: on small screens the preview sticks to the top of the drawer while the rest scrolls.
 */
defineProps<{
  picture: Picture | null;
  words: [string, string];
  ratio: number;
  reel: boolean;
  source: "frame" | "upload";
  hasVideo: boolean;
  /** "unreadable": this browser can't show it. "failed": it didn't load, another try may work. */
  problem: "unreadable" | "failed" | null;
  slow: boolean;
  duration: number | null;
  stills: string[];
  stillCount: number;
  timeLabel: string;
  /** The video is still being opened to learn its shape. */
  measuring?: boolean;
  /** Another way to a frame when the video can't be shown. */
  other?: string;
  /** Ready-made pictures to choose from (small copies), which one is in use, and what they are called. */
  picks?: string[];
  pick?: number | null;
  picking?: boolean;
  picksName?: string;
  disabled?: boolean;
}>();
const design = defineModel<Design>("design", { required: true });
const time = defineModel<number>("time", { required: true });
defineEmits<{ small: [v: boolean]; image: []; frame: []; retry: []; other: []; pick: [i: number] }>();
</script>

<template>
  <div v-if="source === 'frame' && problem" role="alert" class="mb-4 text-small text-warn lg:mb-0">
    <p>{{ problem === "failed" ? "The video didn't load." : "This browser can't show frames from this video. Use an image, or try Chrome or Safari." }}</p>
    <div class="mt-3 flex flex-wrap gap-2">
      <button v-if="problem === 'failed'" type="button" class="btn btn-secondary" @click="$emit('retry')">Try again</button>
      <button type="button" class="btn" :class="problem === 'failed' ? 'btn-ghost' : 'btn-secondary'" @click="$emit('image')">Upload an image</button>
      <button v-if="other" type="button" class="btn btn-ghost" @click="$emit('other')">{{ other }}</button>
    </div>
  </div>
  <template v-else>
    <div class="max-lg:sticky max-lg:-top-4 max-lg:z-10 max-lg:-mx-5 max-lg:-mt-4 max-lg:bg-raised max-lg:px-5 max-lg:pt-4 max-lg:pb-3 [--preview-h:min(240px,30dvh)] lg:[--preview-h:min(515px,58vh)]">
      <CoverPreview v-model="design" :picture="picture" :words="words" :ratio="ratio" :reel="reel" :dim="slow" @small="$emit('small', $event)" />
    </div>
    <div class="max-lg:mb-4 lg:mt-3">
      <template v-if="source === 'frame'">
        <FrameStrip v-if="duration" v-model="time" :duration="duration" :stills="stills" :count="stillCount" :disabled="disabled" />
        <span v-else class="bone block h-[48px] rounded-sm" />
      </template>
      <div v-if="source === 'upload' && picks?.length" role="radiogroup" :aria-label="`${picksName ?? 'Picture'}s to choose from`" class="flex gap-2">
        <button
          v-for="(src, i) in picks"
          :key="src"
          type="button"
          role="radio"
          :aria-checked="pick === i"
          :aria-label="`${picksName ?? 'Picture'} ${i + 1} of ${picks.length}`"
          :disabled="disabled"
          class="relative h-[48px] min-w-0 flex-1 overflow-hidden rounded-sm border bg-app max-md:h-[56px]"
          :class="pick === i ? 'border-accent ring-1 ring-accent' : 'border-line-strong hover:border-fg-3'"
          @click="$emit('pick', i)"
        >
          <img :src="src" alt="" referrerpolicy="no-referrer" class="absolute inset-0 size-full object-cover" />
        </button>
      </div>
      <div class="mt-2 flex min-h-[18px] items-center justify-between gap-3 text-small max-md:min-h-[44px]">
        <span class="tnum min-w-0 truncate text-fg-2" aria-live="off">{{ source === "upload" ? (measuring ? "Reading the video's shape…" : picks?.length && pick != null ? (picking ? "Loading the picture…" : `${picksName ?? "Picture"} ${pick + 1} of ${picks.length}`) : "Your image") : !duration || slow ? "Loading frames…" : `Frame at ${timeLabel}` }}</span>
        <span v-if="source === 'upload' && picks?.length" class="flex shrink-0 gap-4">
          <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" :disabled="disabled" @click="$emit('image')">Use an image</button>
          <button v-if="other" type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" :disabled="disabled" @click="$emit('other')">{{ other }}</button>
        </span>
        <button v-else-if="source === 'frame' || !hasVideo" type="button" class="shrink-0 font-medium text-accent hover:underline max-md:min-h-[44px]" :disabled="disabled" @click="$emit('image')">
          {{ source === "frame" ? "Use an image instead" : "Choose another" }}
        </button>
        <span v-else class="flex shrink-0 gap-4">
          <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" :disabled="disabled" @click="$emit('image')">Choose another</button>
          <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" :disabled="disabled" @click="$emit('frame')">Use a frame</button>
        </span>
      </div>
    </div>
  </template>
</template>
