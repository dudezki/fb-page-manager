<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import AuthDemo from "./AuthDemo.vue";
import Icon from "./Icon.vue";

/**
 * The brand side of the account screens (Figma board 68): one feature at a time, each acted out by AuthDemo.
 * Shown from 1024px up; AuthShell doesn't render it on smaller screens, so phones never download the pictures.
 *
 * The line under the current name is the clock: when its CSS animation ends, the next slide comes. So holding
 * the clock is a play-state, and with reduced motion there is no animation and nothing moves by itself.
 */
const props = defineProps<{ hold?: boolean }>();

const slides = [
  { id: "pages", name: "Pages", title: "All your Pages, one place.", text: "See which Page needs you, switch in a click, and choose who works on each one." },
  { id: "automation", name: "Automation", title: "Answers while you sleep.", text: "Build a workflow that replies in Messenger, tags the chat, and hands over to you when it should." },
  { id: "inbox", name: "Inbox", title: "Every chat, a reply ready.", text: "AI reads the conversation and drafts the answer in your Page’s voice. You press Send." },
  { id: "thumbnail", name: "Thumbnails", title: "Make the cover where you upload.", text: "Take a frame from your video, add two lines of text and pick a style." },
  { id: "writer", name: "AI writer", title: "A week of posts in one go.", text: "AI plans the ideas, writes the captions and picks the times. You check them first." },
  { id: "photos", name: "Photos", title: "A photo shoot without the shoot.", text: "Choose the shot, mood, outfit, hairstyle and place. AI makes the picture." },
] as const;

const at = ref(0);
const slide = computed(() => slides[at.value]!);
/** Stopped with the button. A slide chosen while stopped shows its finished picture instead of a frozen start. */
const stopped = ref(false);
const still = ref(false);
const pointed = ref(false);
const focused = ref(false);
const held = computed(() => props.hold || pointed.value || focused.value);

function show(i: number) {
  at.value = (i + slides.length) % slides.length;
  still.value = stopped.value;
}
function toggle() {
  stopped.value = !stopped.value;
  if (!stopped.value) still.value = false;
}

const tabs = ref<HTMLButtonElement[]>([]);
function onKey(e: KeyboardEvent) {
  const to = { ArrowRight: at.value + 1, ArrowLeft: at.value - 1, Home: 0, End: slides.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  show(to);
  tabs.value[at.value]?.focus();
}
/** A mouse click leaves focus on the name; only keyboard focus should hold the slides. */
const onFocus = (e: FocusEvent) => (focused.value = (e.target as HTMLElement).matches(":focus-visible"));

// Fetched ahead, so no slide starts with an empty picture.
onMounted(() => {
  for (const src of ["/auth/frame.jpg", "/auth/posts.jpg", "/auth/photos.jpg", "/presets/outfit/cottagecore.jpg"]) new Image().src = src;
});
</script>

<template>
  <section
    class="auth-panel flex min-h-dvh flex-col overflow-hidden bg-sidebar px-14 pt-14 pb-11"
    aria-label="What Page Manager does"
    @pointerenter="pointed = true"
    @pointerleave="pointed = false"
    @focusin="onFocus"
    @focusout="focused = false"
  >
    <div class="mx-auto flex w-full max-w-[680px] flex-1 flex-col">
      <Transition name="slide" mode="out-in">
        <div :id="`feature-${slide.id}`" :key="slide.id" role="tabpanel" :aria-labelledby="`feature-tab-${slide.id}`" class="flex flex-1 flex-col">
          <div class="demo-area flex flex-1 items-center pb-8" aria-hidden="true">
            <AuthDemo :id="slide.id" :class="{ 'is-paused': stopped, 'is-still': still }" />
          </div>
          <h2 class="text-[36px] leading-[42px] font-semibold tracking-[-0.02em] text-balance text-fg">{{ slide.title }}</h2>
          <!-- Two lines are kept, so the names below don't move between slides. -->
          <p class="mt-3 min-h-[48px] max-w-[58ch] text-[16px] leading-6 text-fg-2">{{ slide.text }}</p>
        </div>
      </Transition>

      <div class="mt-6 flex items-end gap-2.5">
        <div role="tablist" aria-label="Features" class="flex min-w-0 flex-1 gap-2.5" @keydown="onKey">
          <button
            v-for="(s, i) in slides"
            :id="`feature-tab-${s.id}`"
            :key="s.id"
            ref="tabs"
            type="button"
            role="tab"
            :aria-selected="i === at"
            :aria-controls="i === at ? `feature-${s.id}` : undefined"
            :tabindex="i === at ? 0 : -1"
            class="flex-auto cursor-pointer pt-3 text-left text-small font-medium whitespace-nowrap transition-colors duration-150"
            :class="i === at ? 'text-fg' : 'text-fg-3 hover:text-fg'"
            @click="show(i)"
          >
            {{ s.name }}
            <span class="mt-2 block h-[3px] overflow-hidden rounded-full bg-line-strong">
              <span v-if="i === at" class="clock block h-full rounded-full bg-accent" :class="{ 'is-held': held || stopped }" @animationend="show(at + 1)" />
            </span>
          </button>
        </div>
        <button
          type="button"
          class="pause grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg border border-line-strong text-fg transition-colors duration-150 hover:bg-hover"
          :aria-label="stopped ? 'Play the slides' : 'Pause the slides'"
          @click="toggle"
        >
          <Icon :name="stopped ? 'play' : 'pause'" :size="16" />
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* The picture fades into the panel colour, so the words always sit on a solid ground. */
.auth-panel {
  background-image:
    linear-gradient(
      to bottom,
      color-mix(in srgb, var(--color-sidebar) 72%, transparent) 0%,
      color-mix(in srgb, var(--color-sidebar) 94%, transparent) 60%,
      var(--color-sidebar) 80%
    ),
    url("/auth/panel.jpg");
  background-size: cover;
  background-position: center top;
}
.clock {
  transform-origin: left;
  animation: clock 7s linear;
}
.clock.is-held {
  animation-play-state: paused;
}
@keyframes clock {
  from {
    transform: scaleX(0);
  }
}
.slide-enter-active,
.slide-leave-active {
  transition: opacity 180ms ease-out;
}
.slide-enter-from,
.slide-leave-to {
  opacity: 0;
}
/* Short windows: the words and controls stay, the demo steps aside. */
@media (max-height: 660px) {
  .demo-area > * {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .clock {
    animation: none;
  }
  .pause {
    display: none;
  }
}
</style>
