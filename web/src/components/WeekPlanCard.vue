<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { aiImageUrl } from "../api";
import type { useHoverCard } from "../lib/hoverCard";
import { TILE_GRID } from "../lib/masonry";
import type { PlanPost } from "../lib/weekPlanApi";
import AiStatus from "./AiStatus.vue";
import GeneratingTiles from "./GeneratingTiles.vue";
import Icon from "./Icon.vue";
import IconButton from "./IconButton.vue";

/**
 * One idea of a planned week (Figma 93): its photo, or the photo setup until there is one, then its time, title and
 * caption. The whole card opens the draft. The icon buttons lie over the photo; on phones they sit under the words, so
 * they never cover a face. The card keeps its size through every state.
 */
export type CardState = "idle" | "making" | "writing" | "next" | "scheduling";
const props = defineProps<{
  post: PlanPost;
  time: string;
  state: CardState;
  /** When the work on this card began. */
  startedAt?: number;
  /** The new photo is in place: the tiles shrink away to show it. */
  revealing: boolean;
  /** What went wrong with the last try, shown in place of the caption. */
  problem: string | null;
  /** Another card (or this one) is being worked on, so nothing else can start. */
  busy: boolean;
  /** "about 4¢", when known. */
  cost: string | null;
  /** Two columns on a phone: short words only. */
  narrow: boolean;
  /** Handlers that open the detail card: on the photo for the mouse, on the title for the keyboard. */
  peek: Partial<ReturnType<ReturnType<typeof useHoverCard>["bind"]>>;
}>();
defineEmits<{ photo: []; idea: []; remove: []; stop: [] }>();

const root = ref<HTMLElement | null>(null);
const making = computed(() => props.state === "making");
const writing = computed(() => props.state === "writing");
const to = computed(() => ({ name: "post", params: { id: props.post.id } }));
const caption = computed(() => props.post.caption.trim().split("\n")[0] ?? "");
const photoLabel = computed(() => `${props.post.imageId ? "Make another photo" : "Make photo"}${props.cost ? ` · ${props.cost}` : ""}`);
const mousePeek = computed(() => ({ onPointerenter: props.peek.onPointerenter, onPointerleave: props.peek.onPointerleave }));
const focusPeek = computed(() => ({ onFocus: props.peek.onFocus, onBlur: props.peek.onBlur }));

// The pressed button goes away when the work starts or ends; the keyboard stays on this card.
watch(
  () => props.state,
  async () => {
    if (!root.value?.contains(document.activeElement)) return;
    await nextTick();
    const at = document.activeElement as HTMLElement | null;
    if (!at || at === document.body || at.offsetParent === null) root.value?.focus({ preventScroll: true });
  },
);
</script>

<template>
  <li
    ref="root"
    tabindex="-1"
    class="group/card relative flex flex-col rounded-md bg-surface ring-accent outline-none transition-shadow hover:ring-2 has-[a:focus-visible]:ring-2"
  >
    <div class="relative w-full overflow-hidden rounded-t-md" :style="{ aspectRatio: post.aspect.replace(':', ' / ') }">
      <!-- Above the card's link so it can be hovered, and opens the draft like the rest of the card. -->
      <RouterLink :to="to" tabindex="-1" aria-hidden="true" v-bind="mousePeek" class="absolute inset-0 z-10 block">
        <span v-if="writing" class="bone !rounded-none size-full" />
        <img v-else-if="post.imageId" :src="aiImageUrl(post.imageId)" alt="" class="size-full bg-black object-cover" />
        <span v-else class="grid size-full place-items-center rounded-t-md border border-dashed border-line-strong px-4 text-center text-small text-fg-3 max-md:px-2 max-md:text-cap">
          <span><span v-for="part in post.setup.split(' · ')" :key="part" class="line-clamp-2">{{ part }}</span></span>
        </span>
      </RouterLink>
      <div v-if="making || revealing" class="pointer-events-none absolute inset-0 z-10">
        <GeneratingTiles :grid="TILE_GRID[post.aspect]" :revealing="revealing" :steps="[narrow ? 'Making' : 'Making photo']" />
      </div>
      <span v-if="state === 'next'" class="absolute top-2 left-2 z-10 flex items-center gap-1.5 rounded-md bg-black/65 px-2.5 py-1 text-small font-medium text-white"><Icon name="clock" :size="14" />Next</span>
      <button v-if="making || (writing && narrow)" type="button" class="absolute top-2 right-2 z-20 h-8 rounded-md bg-black/75 px-3 text-small font-medium text-bad hover:bg-black/90 max-md:h-[44px]" @click="$emit('stop')">Stop</button>
    </div>

    <div class="relative px-3 pt-2.5 pb-3.5 max-md:px-2.5 max-md:pb-1.5">
      <p class="flex items-center gap-2 text-cap text-fg-2">
        <span class="tnum min-w-0 flex-1 truncate">{{ time }}</span>
        <span v-if="state === 'scheduling'" role="status">{{ narrow ? "…" : "Scheduling…" }}</span>
        <span v-else-if="post.status !== 'draft'" class="flex shrink-0 items-center gap-1 font-medium text-ok"><Icon name="check" :size="14" /><span :class="{ 'sr-only': narrow }">{{ post.status === "posted" ? "Posted" : "Scheduled" }}</span></span>
      </p>
      <!-- While a new idea is written the old words keep their place, unseen, so the card keeps its height. -->
      <div class="mt-1" :class="{ invisible: writing }">
        <RouterLink :to="to" v-bind="focusPeek" class="line-clamp-2 text-body font-medium outline-none after:absolute after:inset-0">{{ post.ideaTitle || "Untitled idea" }}</RouterLink>
        <p class="mt-1 line-clamp-2 min-h-[2lh] text-small" :class="problem ? 'text-bad' : 'text-fg-3'">{{ problem ?? caption }}</p>
      </div>
      <div v-if="writing" class="absolute inset-x-3 top-8 max-md:inset-x-2.5">
        <div class="flex items-center justify-between gap-2">
          <AiStatus state="working" :steps="[narrow ? 'Writing' : 'Writing a new idea']" :started-at="startedAt" />
          <button v-if="!narrow" type="button" class="relative z-10 text-small font-medium text-bad hover:underline" @click="$emit('stop')">Stop</button>
        </div>
        <span class="bone mt-1.5 h-2.5 w-full" /><span class="bone mt-2 h-2.5 w-3/5" />
      </div>
    </div>

    <!-- Always there while there is no photo, and wherever nothing can hover; over a photo they come with the pointer or Tab. -->
    <div
      v-if="post.status === 'draft'"
      class="z-20 flex transition-opacity duration-150 max-md:justify-between max-md:px-1.5 max-md:pb-1.5 motion-reduce:transition-none md:absolute md:top-2 md:right-2 md:gap-1.5"
      :class="[{ 'md:hidden': busy }, post.imageId ? 'md:opacity-0 md:group-focus-within/card:opacity-100 md:group-hover/card:opacity-100 [@media(hover:none)]:!opacity-100' : '']"
    >
      <IconButton small align="end" :label="photoLabel" :disabled="busy" class="rounded-md md:bg-black/65 [&>button]:md:text-white" :class="{ '!bg-accent [&>button]:!text-accent-on [&>button]:hover:!bg-white/20': !post.imageId && !busy }" @click="$emit('photo')"><Icon name="image" :size="16" /></IconButton>
      <IconButton small align="end" label="New idea" :disabled="busy" class="rounded-md md:bg-black/65 [&>button]:md:text-white" @click="$emit('idea')"><Icon name="refresh" :size="16" /></IconButton>
      <IconButton small align="end" danger label="Remove" :disabled="busy" class="rounded-md md:bg-black/65 [&>button]:md:text-white" @click="$emit('remove')"><Icon name="trash" :size="16" /></IconButton>
    </div>
  </li>
</template>
