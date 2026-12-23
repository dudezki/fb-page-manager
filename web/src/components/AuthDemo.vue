<script setup lang="ts">
import Icon from "./Icon.vue";

/**
 * The six acted-out features on the account screens (Figma board 68). Names, chats and times are examples.
 *
 * Every element is drawn in its finished state and only animates *from* something, once, after its own delay
 * (`--d`). So with reduced motion, or `is-still`, removing the animations leaves the finished picture.
 * Pages is the exception: it is drawn as it starts, and its animations move on from there and stay (`forwards`).
 */
defineProps<{ id: "pages" | "automation" | "inbox" | "thumbnail" | "writer" | "photos" }>();

const d = (seconds: number) => ({ "--d": `${seconds}s` });
const pages = [
  { short: "BB", name: "Brew & Bean Coffee", waiting: 8, people: ["AC", "LS"] },
  { short: "SA", name: "Santos Auto Detailing", waiting: 3, people: ["LS"] },
  { short: "LB", name: "Luna Bakes", waiting: 0, people: ["MR", "AC"] },
  { short: "TR", name: "Tala Travels", waiting: 1, people: ["MR"] },
];
const draft = "Hi Mara! Part 2 lands Friday at 6 PM. Want me to message you when it’s up?".split(" ");
const covers = ["headline", "poster", "comic", "tall"] as const;
const week = [
  { day: "Mon", title: "Behind the lantern scene", time: "9:00 AM" },
  { day: "Tue", title: "Which gate would you open?", time: "6:00 PM" },
  { day: "Wed", title: "The dragon wakes", time: "6:00 PM" },
];
const picks = [
  { name: "Mood", count: 10 },
  { name: "Outfit", count: 40 },
  { name: "Place", count: 40 },
];
</script>

<template>
  <div class="demo relative h-[330px] w-full select-none">
    <!-- A message comes in on the second Page, the highlight goes there, and its count clears. -->
    <div v-if="id === 'pages'" class="sheet px-2.5! pt-3.5! pb-2.5!">
      <p class="page h-[28px]! text-cap text-fg-3"><span class="flex-1">Your Pages</span><span class="w-[56px] text-center">Waiting</span><span class="w-[76px]">People</span></p>
      <div class="relative mt-[4px] grid gap-[4px]">
        <span class="current absolute inset-x-0 top-0 h-[58px] rounded-lg bg-accent-soft" />
        <div v-for="(page, i) in pages" :key="page.short" class="page relative">
          <span class="initials grid size-9 shrink-0 place-items-center rounded-lg text-cap font-semibold text-accent" :class="[i ? 'bg-accent-soft' : 'bg-surface', { left: i === 0, reached: i === 1 }]">{{ page.short }}</span>
          <span class="min-w-0 flex-1 truncate text-body font-medium text-fg">{{ page.name }}</span>
          <span class="grid w-[56px] place-items-center *:[grid-area:1/1]">
            <span v-if="page.waiting" class="count" :class="{ before: i === 1 }">{{ page.waiting }}</span>
            <span v-if="i === 1" class="count after">{{ page.waiting + 1 }}</span>
          </span>
          <span class="flex w-[76px]">
            <span v-for="(person, n) in page.people" :key="person" class="grid size-[28px] place-items-center rounded-full border-2 border-surface bg-raised text-[11px] font-medium text-fg-2" :class="{ '-ml-1.5': n }">{{ person }}</span>
          </span>
        </div>
      </div>
    </div>

    <!-- A message comes in, the Agent answers it, the reply goes out. -->
    <template v-else-if="id === 'automation'">
      <svg class="wires" viewBox="0 0 100 330" preserveAspectRatio="none">
        <path d="M21 58V92M21 224V258M42 144C50 144 50 29 58 29M42 172C50 172 50 117 58 117M42 200C50 200 50 205 58 205" />
      </svg>
      <svg class="wires lit down" :style="d(0.6)" viewBox="0 0 100 330" preserveAspectRatio="none"><path d="M21 58V92" /></svg>
      <svg class="wires lit across" :style="d(1.9)" viewBox="0 0 100 330" preserveAspectRatio="none"><path d="M42 144C50 144 50 29 58 29" /></svg>

      <div class="step rise lit-box left-0 top-0" :style="d(0.15)">
        <Icon name="message" :size="18" class="text-ok" />
        <p><b>New message</b><small>“Open on Sunday?”</small></p>
      </div>
      <div class="lit-box absolute top-[92px] left-0 h-[132px] w-[42%] rounded-lg border border-ok bg-surface px-3.5 py-[10px]" :style="d(0.95)">
        <p class="flex h-[28px] items-center gap-2.5 text-body font-medium whitespace-nowrap text-fg">
          <Icon name="sparkles" :size="18" class="think text-ok" :style="d(0.95)" />Answer as the Page
        </p>
        <p class="lit-text h-[28px] text-right text-small leading-[28px] text-ok" :style="d(1.75)">Answered</p>
        <p class="h-[28px] text-right text-small leading-[28px] text-fg-2">Quote ready</p>
        <p class="h-[28px] text-right text-small leading-[28px] text-fg-2">Not sure</p>
      </div>
      <div class="step lit-box right-0 top-0" :style="d(2.3)">
        <Icon name="send" :size="18" class="lit-text text-ok" :style="d(2.3)" />
        <p><b>Reply in Messenger</b><small class="fade" :style="d(2.45)">Sent</small></p>
      </div>
      <div class="step right-0 top-[88px] border-line-strong!">
        <Icon name="tag" :size="18" class="text-fg-2" />
        <p><b>Tag the chat</b><small>Quote</small></p>
      </div>
      <div class="step right-0 top-[176px] border-line-strong!">
        <Icon name="user" :size="18" class="text-fg-2" />
        <p><b>Hand over</b><small>To your team</small></p>
      </div>
      <div class="absolute top-[258px] left-0 grid w-[42%] grid-cols-3 text-center text-cap text-fg-2">
        <p v-for="(tool, i) in [['list', 'Replies'], ['chart', 'Page data'], ['edit', 'Notes']] as const" :key="tool[0]">
          <span class="use mx-auto mb-1.5 grid size-[34px] place-items-center rounded-full border border-line-strong bg-raised" :style="d(1.15 + i * 0.15)">
            <Icon :name="tool[0]" :size="16" />
          </span>
          {{ tool[1] }}
        </p>
      </div>
    </template>

    <!-- The question arrives, the draft writes itself, Send lights up. -->
    <div v-else-if="id === 'inbox'" class="sheet">
      <p class="flex items-center gap-2.5 text-body font-medium text-fg">
        <span class="rounded-full bg-accent-soft px-[7px] py-[5px] text-cap font-semibold text-accent">MR</span>Mara Reyes
        <span class="text-cap font-normal text-fg-3">2 min ago</span>
      </p>
      <p class="rise mt-3 w-fit rounded-[14px] bg-raised px-3.5 py-2.5 text-body text-fg" :style="d(0.25)">Hi! When is part 2 coming out?</p>
      <div class="lit-draft mt-3 rounded-xl border border-accent bg-app px-4 py-3.5" :style="d(0.9)">
        <span class="fade chip bg-accent-soft text-accent" :style="d(0.9)">AI draft</span>
        <p class="mt-3 text-[15px] leading-[22px] text-fg">
          <template v-for="(word, i) in draft" :key="i"><span class="word" :style="d(1.15 + i * 0.075)">{{ word }}</span>{{ " " }}</template>
        </p>
        <p class="mt-3 flex gap-2 text-small font-medium whitespace-nowrap">
          <span v-for="tool in ['Shorter', 'Friendlier', 'Fix grammar']" :key="tool" class="rounded-lg border border-line-strong bg-surface px-2.5 py-1.5 text-fg-2">{{ tool }}</span>
          <span class="ready rounded-lg border border-accent bg-accent px-3.5 py-1.5 font-semibold text-accent-on" :style="d(2.5)">Send</span>
        </p>
      </div>
      <p class="mt-3 flex gap-2">
        <span class="fade chip bg-ok-soft text-ok" :style="d(2.7)">Warm</span>
        <span class="fade chip bg-raised text-fg-2" :style="d(2.8)">Follows the series</span>
        <span class="fade chip bg-raised text-fg-2" :style="d(2.9)">Replies fast</span>
      </p>
    </div>

    <!-- The frame is found on the strip, then the words try three styles. -->
    <div v-else-if="id === 'thumbnail'" class="flex h-full gap-5">
      <div class="relative h-full w-[186px] shrink-0 overflow-hidden rounded-xl border border-line-strong">
        <img src="/auth/frame.jpg" alt="" class="scrub size-full object-cover" />
        <p class="cover cover-poster try-1"><span>Aganan</span><span>Flyover</span></p>
        <p class="cover cover-comic try-2"><span>Aganan</span><span>Flyover</span></p>
        <p class="cover cover-headline try-3"><span>Aganan</span><span>Flyover</span></p>
      </div>
      <div class="flex min-w-0 flex-1 flex-col text-small font-medium text-fg-2">
        <p>Style</p>
        <div class="relative mt-2 grid grid-cols-2 gap-3">
          <div v-for="c in covers" :key="c" class="relative h-[92px] overflow-hidden rounded-lg">
            <img src="/auth/frame.jpg" alt="" class="size-full object-cover object-[50%_20%]" />
            <p class="cover cover-small" :class="`cover-${c}`"><span>Aganan</span><span>Flyover</span></p>
          </div>
          <span class="chosen-style absolute top-0 left-0 h-[92px] w-[calc(50%-6px)] rounded-lg border-2 border-accent" />
        </div>
        <p class="mt-auto">Pick the frame</p>
        <div class="relative mt-2 flex h-[52px] overflow-hidden rounded-md">
          <img v-for="n in 6" :key="n" src="/auth/frame.jpg" alt="" class="h-full w-1/6 object-cover" :style="{ objectPosition: `50% ${[8, 32, 62, 74, 88, 100][n - 1]}%` }" />
          <span class="chosen-frame absolute inset-y-0 left-0 w-1/6 rounded-[4px] border-[3px] border-accent" />
        </div>
      </div>
    </div>

    <!-- The week fills in, one day after another. -->
    <div v-else-if="id === 'writer'" class="sheet">
      <p class="flex items-center justify-between text-body font-medium text-fg">Next week<span class="fade chip bg-accent-soft text-accent" :style="d(0.2)">7 ideas by AI</span></p>
      <div v-for="(post, i) in week" :key="post.day" class="mt-3.5 flex items-center gap-3.5">
        <span class="w-[30px] text-small font-medium text-fg-3">{{ post.day }}</span>
        <span class="size-16 shrink-0 rounded-lg bg-raised"><span class="post develop block size-full rounded-lg" :style="{ ...d(0.45 + i * 0.7), '--col': i }" /></span>
        <p class="min-w-0 flex-1 text-body font-medium text-fg">
          <span class="wipe block truncate" :style="d(0.6 + i * 0.7)">{{ post.title }}</span>
          <span class="fade block text-small font-normal text-fg-2" :style="d(0.95 + i * 0.7)">Caption and hashtags ready</span>
        </p>
        <span class="fade tnum text-small whitespace-nowrap text-fg-3" :style="d(1.05 + i * 0.7)">{{ post.time }}</span>
      </div>
    </div>

    <!-- Mood, outfit and place are picked, then the photo develops. -->
    <div v-else class="flex h-full gap-[18px]">
      <div class="relative h-full w-[206px] shrink-0 overflow-hidden rounded-xl border border-line-strong bg-raised">
        <p class="making absolute inset-0 flex items-center justify-center gap-2 text-small text-fg-2"><Icon name="sparkles" :size="16" class="text-accent" />Making the photo…</p>
        <img src="/presets/outfit/cottagecore.jpg" alt="" class="develop slow relative size-full object-cover" :style="d(2.35)" />
      </div>
      <div class="flex min-w-0 flex-1 flex-col justify-between">
        <div v-for="(row, y) in picks" :key="row.name">
          <p class="flex justify-between text-small font-medium text-fg-2">{{ row.name }}<span class="font-normal text-fg-3">{{ row.count }} to pick from</span></p>
          <div class="mt-2 grid grid-cols-4 gap-2">
            <span v-for="x in 4" :key="x" class="photo relative h-[76px] rounded-lg" :style="{ '--x': x - 1, '--y': y }">
              <span v-if="x === 1" class="pick absolute inset-0 rounded-lg border-2 border-accent" :style="d(0.4 + y * 0.6)" />
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* The cover styles' own fonts, the same files the thumbnail maker uses. */
@font-face {
  font-family: "Cover Headline";
  font-weight: 900;
  font-style: italic;
  src: url("/fonts/covers/barlow-condensed.woff2") format("woff2");
}
@font-face {
  font-family: "Cover Poster";
  src: url("/fonts/covers/anton.woff2") format("woff2");
}
@font-face {
  font-family: "Cover Comic";
  src: url("/fonts/covers/bangers.woff2") format("woff2");
}
@font-face {
  font-family: "Cover Tall";
  src: url("/fonts/covers/bebas-neue.woff2") format("woff2");
}

.sheet {
  width: 100%;
  border: 1px solid var(--color-line-strong);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  padding: 16px 18px;
}
.chip {
  display: inline-block;
  border-radius: 999px;
  padding: 3px 8px;
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
}

/* Pages */
.page {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 58px;
  padding: 0 10px;
}
.after {
  opacity: 0;
  animation: arrive 3s linear 1.2s forwards;
}
.before {
  animation: gone 1ms linear 1.2s forwards;
}
.current {
  animation: next-page 500ms var(--ease-out-expo) 2.8s forwards;
}
.initials.left {
  animation: tint 300ms ease-out 2.8s forwards;
}
.initials.reached {
  animation: untint 300ms ease-out 2.8s forwards;
}

/* Automation */
.step {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 42%;
  height: 58px;
  padding: 0 14px;
  border: 1px solid var(--color-ok);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
}
.step > :first-child {
  flex-shrink: 0;
}
.step p {
  min-width: 0;
}
.step b,
.step small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.step b {
  color: var(--color-fg);
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
}
.step small {
  color: var(--color-fg-3);
  font-size: 12px;
  line-height: 16px;
}
.wires {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: var(--color-fg-3);
  stroke-width: 1.5;
  stroke-dasharray: 5 4;
}
.wires path {
  vector-effect: non-scaling-stroke;
}
.wires.lit {
  stroke: var(--color-ok);
  stroke-width: 2;
  stroke-dasharray: none;
}

/* Thumbnails */
.cover {
  position: absolute;
  inset-inline: 0;
  top: 30%;
  display: grid;
  justify-items: center;
  color: #fff;
  font-size: 50px;
  line-height: 0.95;
  text-transform: uppercase;
  text-shadow: 0 2px 8px rgb(0 0 0 / 0.45);
}
.cover-small {
  top: 18px;
  font-size: 30px;
}
.cover-headline {
  font-family: "Cover Headline";
  font-weight: 900;
  font-style: italic;
}
.cover-headline span:last-child {
  color: #ffc94d;
}
.cover-poster {
  font-family: "Cover Poster";
  font-weight: 400;
  line-height: 1.08;
}
.cover-comic {
  font-family: "Cover Comic";
  font-weight: 400;
}
.cover-comic span:first-child {
  color: #ffe14a;
}
.cover-tall {
  font-family: "Cover Tall";
  font-weight: 400;
}
.cover-tall span:last-child {
  color: #9ed2ff;
}
.cover-poster:not(.cover-small) {
  font-size: 42px;
}
.try-1,
.try-2 {
  opacity: 0;
}
.chosen-frame {
  transform: translateX(200%);
}

/* AI writer and photos: one picture sheet each, so a slide costs one request. */
.post {
  background: url("/auth/posts.jpg") calc(var(--col) * 50%) 0 / 300% 100%;
}
.photo {
  background: url("/auth/photos.jpg") calc(var(--x) * 100% / 3) calc(var(--y) * 50%) / 400% 300%;
}

/* Motion. Each plays once, from a start state to the finished one. */
.rise,
.fade,
.word,
.wipe,
.develop,
.pick,
.use,
.think,
.ready,
.lit-box,
.lit-draft,
.lit-text,
.wires.lit {
  animation: 450ms var(--ease-out-expo) var(--d, 0s) backwards;
}
.rise {
  animation-name: rise;
}
.rise.lit-box {
  animation-name: rise;
}
.fade {
  animation-name: fade;
}
.word {
  animation-name: fade;
  animation-duration: 160ms;
}
.wipe {
  animation-name: wipe;
  animation-duration: 600ms;
}
.develop {
  animation-name: develop;
  animation-duration: 600ms;
}
.develop.slow {
  animation-duration: 1100ms;
}
.pick {
  animation-name: pick;
}
.use {
  animation-name: use;
  animation-duration: 600ms;
}
.think {
  animation-name: think;
  animation-duration: 800ms;
  animation-timing-function: ease-in-out;
}
.ready {
  animation-name: ready;
}
.lit-box:not(.rise) {
  animation-name: unlit-box;
}
.lit-draft {
  animation-name: unlit-box;
}
.lit-text {
  animation-name: unlit-text;
}
.wires.down {
  animation-name: down;
  animation-duration: 350ms;
}
.wires.across {
  animation-name: across;
  animation-duration: 550ms;
  animation-timing-function: ease-in-out;
}
.making {
  opacity: 0;
  animation: making 1.1s ease-out 1.6s;
}
.scrub {
  object-position: 50% 62%;
  animation: scrub 1.3s cubic-bezier(0.65, 0, 0.35, 1) 0.2s backwards;
}
.chosen-frame {
  animation: seek 1.3s cubic-bezier(0.65, 0, 0.35, 1) 0.2s backwards;
}
.chosen-style {
  animation: choose 1.9s var(--ease-out-expo) 1.4s backwards;
}
.try-1 {
  animation: try 700ms linear 1.5s;
}
.try-2 {
  animation: try 700ms linear 2.2s;
}
.try-3 {
  animation: fade 300ms ease-out 2.9s backwards;
}

@keyframes gone {
  to {
    opacity: 0;
  }
}
/* The higher count swells in, waits for the highlight, then goes. */
@keyframes arrive {
  0% {
    opacity: 1;
    transform: none;
  }
  5% {
    transform: scale(1.35);
  }
  12%,
  88% {
    opacity: 1;
    transform: none;
  }
  100% {
    opacity: 0;
    transform: scale(0.6);
  }
}
@keyframes next-page {
  to {
    transform: translateY(62px);
  }
}
@keyframes tint {
  to {
    background-color: var(--color-accent-soft);
  }
}
@keyframes untint {
  to {
    background-color: var(--color-surface);
  }
}
@keyframes rise {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
}
@keyframes fade {
  from {
    opacity: 0;
  }
}
@keyframes wipe {
  from {
    clip-path: inset(0 100% 0 0);
  }
  to {
    clip-path: inset(0);
  }
}
@keyframes develop {
  from {
    opacity: 0;
    filter: blur(14px);
  }
}
@keyframes pick {
  from {
    opacity: 0;
    transform: scale(1.18);
  }
}
@keyframes use {
  40% {
    border-color: var(--color-ok);
    color: var(--color-ok);
  }
}
@keyframes think {
  50% {
    transform: rotate(90deg) scale(1.25);
  }
}
@keyframes ready {
  from {
    border-color: var(--color-line-strong);
    background: var(--color-surface);
    color: var(--color-fg-3);
  }
}
@keyframes unlit-box {
  from {
    border-color: var(--color-line-strong);
  }
}
@keyframes unlit-text {
  from {
    color: var(--color-fg-2);
  }
}
@keyframes down {
  from {
    clip-path: inset(0 0 100% 0);
  }
  to {
    clip-path: inset(0);
  }
}
@keyframes across {
  from {
    clip-path: inset(0 60% 0 0);
  }
  to {
    clip-path: inset(0);
  }
}
@keyframes making {
  0%,
  100% {
    opacity: 0;
  }
  20%,
  70% {
    opacity: 1;
  }
}
@keyframes scrub {
  from {
    object-position: 50% 8%;
    transform: scale(1.35);
  }
}
@keyframes seek {
  from {
    transform: none;
  }
}
@keyframes choose {
  0%,
  35% {
    transform: translate(calc(100% + 12px), 0);
  }
  42%,
  75% {
    transform: translate(0, calc(100% + 12px));
  }
  82%,
  100% {
    transform: none;
  }
}
@keyframes try {
  0%,
  100% {
    opacity: 0;
  }
  15%,
  90% {
    opacity: 1;
  }
}

.is-paused,
.is-paused * {
  animation-play-state: paused !important;
}
.is-still * {
  animation: none !important;
}
@media (prefers-reduced-motion: reduce) {
  .demo * {
    animation: none !important;
  }
}
</style>
