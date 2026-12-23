<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useHoverCard } from "../../lib/hoverCard";
import type { ChatStyle, StyleBar } from "../../lib/inboxApi";
import Icon from "../Icon.vue";

/**
 * How this person chats: five bars in words, and tips for answering (Figma 65). Hovering, focusing or tapping a bar
 * shows the message it is based on. While the AI reads, the rows keep their size and only the values are placeholders.
 */
const props = defineProps<{ reading: ChatStyle["reading"]; loading: boolean }>();

const LABELS = ["Warmth", "Openness", "Playfulness", "Directness", "Interest"];
const CARE = {
  low: "Go gently. They sounded low in recent messages. Be kind, don't push, and suggest talking to someone they trust.",
  attached: "Go gently. They seem to be getting very attached. Be kind and honest, and don't encourage them to depend on this Page.",
} as const;
const care = computed(() => (props.reading && props.reading.care !== "none" ? CARE[props.reading.care] : null));
const rows = computed(() => (props.reading?.bars.length ? props.reading.bars.map((b) => b.label) : LABELS));
const basis = (b: StyleBar) => (b.basedOn === null ? "Counted from their messages" : b.basedOn ? `Based on ${b.basedOn} message${b.basedOn === 1 ? "" : "s"}` : "Its messages were removed");
const spoken = (b: StyleBar) => [`${b.label}: ${b.word}, ${b.level} of 5.`, b.why, `${basis(b)}.`, b.quote ? `“${b.quote}”` : ""].filter(Boolean).join(" ");

const { item: bar, anchor, open, close, toggle, bind } = useHoverCard<StyleBar>(200);
const W = 260;
const card = ref<HTMLElement | null>(null);
const pos = ref({ left: 0, top: 0 });
watch(
  [open, anchor, bar],
  async () => {
    if (!open.value || !anchor.value) return;
    await nextTick();
    const r = anchor.value.getBoundingClientRect();
    const h = card.value?.offsetHeight ?? 120;
    const below = r.bottom + 6 + h < window.innerHeight - 8;
    pos.value = { left: Math.max(8, Math.min(r.left, window.innerWidth - W - 8)), top: below ? r.bottom + 6 : Math.max(8, r.top - h - 6) };
  },
  { flush: "post" },
);
watch(() => [props.reading, props.loading], close);
// A mouse already has the card open from hovering; a tap or Enter has to open and close it.
const onClick = (b: StyleBar, e: MouseEvent) => (e as PointerEvent).pointerType !== "mouse" && toggle(b, e.currentTarget as HTMLElement);
const outside = (e: Event) => open.value && !anchor.value?.contains(e.target as Node) && close();
onMounted(() => {
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("scroll", close, true); // the card is fixed, so it would drift from its bar
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("scroll", close, true);
});
</script>

<template>
  <p v-if="reading?.withheld && !loading" class="text-small text-fg-2">The AI left this person out, so there are no bars.</p>
  <div v-else class="flex flex-col gap-3">
    <p v-if="care" class="flex gap-2 rounded-md bg-warn-soft p-2.5 text-small text-warn" :class="{ 'opacity-60': loading }"><Icon name="alert" :size="16" class="mt-0.5 shrink-0" />{{ care }}</p>

    <ul class="-mx-2 flex flex-col">
      <template v-if="loading">
        <li v-for="l in rows" :key="l" class="flex flex-col justify-center gap-1.5 px-2 py-1.5 max-md:min-h-[44px]">
          <span class="flex items-center justify-between gap-2 text-small text-fg-2">{{ l }}<span class="bone h-2.5 w-20" aria-hidden="true" /></span>
          <span class="bone h-[5px] w-full" aria-hidden="true" />
        </li>
      </template>
      <template v-else>
        <li v-for="b in reading?.bars" :key="b.key">
          <button
            type="button"
            class="flex w-full cursor-default flex-col justify-center gap-1.5 rounded-md px-2 py-1.5 text-left hover:bg-hover max-md:min-h-[44px]"
            :class="{ 'bg-hover': open && bar === b }"
            :aria-label="spoken(b)"
            v-bind="bind(b)"
            @click="onClick(b, $event)"
          >
            <span class="flex w-full items-center justify-between gap-2 text-small"
              ><span class="text-fg-2">{{ b.label }}</span><span class="min-w-0 truncate font-medium">{{ b.word }}</span></span
            >
            <span class="flex w-full gap-[3px]" aria-hidden="true"><span v-for="i in 5" :key="i" class="h-[5px] flex-1 rounded-[2px]" :class="i <= b.level ? 'bg-fg-2' : 'bg-line-strong'" /></span>
          </button>
        </li>
      </template>
    </ul>

    <div v-if="reading?.tips.length" class="flex flex-col gap-1.5" :class="{ 'opacity-60': loading }">
      <h4 class="text-small font-medium text-fg-2">How to reply</h4>
      <ul class="flex list-disc flex-col gap-1 pl-4 text-small wrap-anywhere marker:text-fg-3">
        <li v-for="t in reading.tips" :key="t">{{ t }}</li>
      </ul>
    </div>
  </div>

  <Teleport to="body">
    <Transition
      enter-from-class="opacity-0"
      leave-to-class="opacity-0"
      enter-active-class="transition-opacity duration-[120ms] motion-reduce:transition-none"
      leave-active-class="transition-opacity duration-100 motion-reduce:transition-none"
    >
      <div
        v-if="open && bar"
        ref="card"
        aria-hidden="true"
        class="pointer-events-none fixed z-[60] flex flex-col gap-1.5 rounded-md border border-line-strong bg-raised p-3 text-small shadow-[0_16px_36px_-8px_rgb(0_0_0/0.55)]"
        :style="{ left: `${pos.left}px`, top: `${pos.top}px`, width: `${W}px` }"
      >
        <p class="tnum text-cap font-medium text-fg-2">{{ basis(bar) }}</p>
        <p v-if="bar.quote" class="wrap-anywhere">“{{ bar.quote }}”</p>
        <p v-if="bar.why" class="text-fg-2">{{ bar.why }}</p>
      </div>
    </Transition>
  </Teleport>
</template>
