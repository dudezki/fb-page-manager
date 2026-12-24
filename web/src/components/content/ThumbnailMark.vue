<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { ThumbnailChange } from "../../api";
import { useHoverCard } from "../../lib/hoverCard";
import { answer, dayOf, toneOf } from "../../lib/thumbnailResults";
import Icon from "../Icon.vue";

/** The result of a video's new thumbnail, beside its views: the short answer on hover or focus, the full one on press. */
defineOptions({ inheritAttrs: false }); // the card is a second root, so the parent's classes are passed on by hand
const props = defineProps<{ change: ThumbnailChange }>();
defineEmits<{ open: [] }>();

const title = computed(() => answer(props.change).title);
const when = computed(() => `New thumbnail on ${dayOf(props.change.changedAt)}, over ${props.change.days} ${props.change.days === 1 ? "day" : "days"}`);
const { anchor, open, close, bind } = useHoverCard<string>(200);

const card = ref<HTMLElement | null>(null);
const pos = ref({ left: 0, top: 0 });
watch(
  open,
  async (on) => {
    if (!on || !anchor.value) return;
    await nextTick();
    const r = anchor.value.getBoundingClientRect();
    const [w, h] = [card.value?.offsetWidth ?? 240, card.value?.offsetHeight ?? 56];
    const below = r.bottom + 8 + h <= window.innerHeight - 8;
    pos.value = { left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), top: below ? r.bottom + 8 : r.top - 8 - h };
  },
  { flush: "post" },
);
</script>

<template>
  <!-- On phones the text stays small but the area to press is 44px tall. -->
  <button
    type="button"
    class="tnum relative inline-flex items-center gap-0.5 align-bottom rounded-sm text-cap font-medium hover:underline max-md:after:absolute max-md:after:-inset-x-2 max-md:after:-inset-y-3.5 max-md:after:content-['']"
    :class="[toneOf(change.percent), $attrs.class]"
    aria-haspopup="dialog"
    :aria-label="`${title}. ${when}`"
    v-bind="bind(change.id)"
    @click="(close(), $emit('open'))"
  >
    <template v-if="change.outcome === 'same'">No clear change</template>
    <template v-else><Icon name="arrow-up" :size="12" :class="change.outcome === 'worse' && 'rotate-180'" /> {{ Math.abs(change.percent!) }}%</template>
  </button>
  <Teleport to="body">
    <Transition enter-from-class="opacity-0" leave-to-class="opacity-0" enter-active-class="transition-opacity duration-[120ms] motion-reduce:transition-none" leave-active-class="transition-opacity duration-100 motion-reduce:transition-none">
      <div
        v-if="open"
        ref="card"
        aria-hidden="true"
        class="pointer-events-none fixed z-[60] w-max max-w-[280px] rounded-md border border-line-strong bg-raised px-3 py-2 shadow-[0_16px_36px_-8px_rgb(0_0_0/0.55)]"
        :style="{ left: `${pos.left}px`, top: `${pos.top}px` }"
      >
        <p class="text-small font-medium text-fg">{{ title }}</p>
        <p class="tnum mt-0.5 text-cap text-fg-2">{{ when }}</p>
      </div>
    </Transition>
  </Teleport>
</template>
