<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { Artwork } from "../api";
import { formatCost, modelById } from "../lib/imageModels";
import ModelLogo from "./ModelLogo.vue";

/**
 * Detail card for a hovered draft thumbnail, so drafts from different models can be compared at a glance.
 * Teleported above the drawer and positioned against the thumbnail; informational only (no controls), so
 * it is hidden from assistive tech: each thumbnail's own label carries the same facts.
 */
const props = defineProps<{ artwork: Artwork | null; anchor: HTMLElement | null; open: boolean; src: (a: Artwork) => string }>();

const W = 300;
const GAP = 10;
const card = ref<HTMLElement | null>(null);
const pos = ref({ left: 0, top: 0, caret: 0, below: false });

async function place() {
  if (!props.open || !props.anchor) return;
  await nextTick();
  const r = props.anchor.getBoundingClientRect();
  const h = card.value?.offsetHeight ?? 360;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - 48), window.innerWidth - W - 8);
  const below = r.top - h - GAP < 8;
  pos.value = { left, top: below ? r.bottom + GAP : r.top - h - GAP, caret: Math.min(Math.max(16, r.left + r.width / 2 - left), W - 16), below };
}
watch(() => [props.open, props.anchor, props.artwork], place, { flush: "post" });

const model = computed(() => (props.artwork ? modelById(props.artwork.model) : undefined));
const SHAPE: Record<string, string> = { "16:9": "16:9 · Video", "9:16": "9:16 · Reel", "1:1": "1:1 · Square", "4:5": "4:5 · Feed" };
const cost = computed(() => {
  const a = props.artwork;
  if (!a) return "";
  const c = formatCost(a.costUsd);
  const tokens = a.tokensIn != null && a.tokensOut != null ? `${a.tokensIn.toLocaleString()} in / ${a.tokensOut.toLocaleString()} out tokens` : "";
  return [c ? `${c}${a.tokensIn == null ? " per image" : ""}` : "Cost not reported", tokens].filter(Boolean).join(" · ");
});
const made = computed(() => {
  const a = props.artwork;
  if (!a) return "";
  const when = new Date(a.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return a.createdByName ? `${when} · ${a.createdByName}` : when;
});
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-from-class="opacity-0 translate-y-1"
      leave-to-class="opacity-0"
      enter-active-class="transition duration-[120ms] ease-out motion-reduce:transition-none"
      leave-active-class="transition-opacity duration-100 motion-reduce:transition-none"
    >
      <div
        v-if="open && artwork"
        ref="card"
        aria-hidden="true"
        class="pointer-events-none fixed z-[60] rounded-[10px] border border-line-strong bg-raised p-3.5 shadow-[0_16px_36px_-8px_rgb(0_0_0/0.55)]"
        :style="{ left: `${pos.left}px`, top: `${pos.top}px`, width: `${W}px` }"
      >
        <span
          class="absolute size-2.5 rotate-45 border-line-strong bg-raised"
          :class="pos.below ? '-top-[6px] border-t border-l' : '-bottom-[6px] border-r border-b'"
          :style="{ left: `${pos.caret - 5}px` }"
        />
        <div class="grid place-items-center overflow-hidden rounded-md bg-black">
          <img :src="src(artwork)" alt="" class="max-h-56 w-auto max-w-full" @load="place" />
        </div>

        <div class="mt-3 flex items-center gap-2.5">
          <ModelLogo :provider="model?.provider ?? ''" :size="28" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-small font-semibold text-fg">{{ model?.label ?? artwork.model }}</p>
            <p v-if="model?.gateway" class="truncate font-mono text-[11px] text-fg-3">{{ model.gateway }}</p>
          </div>
          <span v-if="artwork.appliedAt" class="shrink-0 rounded bg-ok-soft px-1.5 py-0.5 text-[11px] font-medium text-ok">On Facebook</span>
        </div>

        <dl class="mt-3 grid grid-cols-[58px_1fr] gap-x-2 gap-y-1.5 text-cap">
          <dt class="text-fg-3">Rating</dt>
          <dd v-if="artwork.rating" class="tnum text-[#f5b942]">
            <span class="tracking-[0.1em]"
              >{{ "★".repeat(artwork.rating) }}<span class="text-fg-3">{{ "☆".repeat(5 - artwork.rating) }}</span></span
            >
            {{ artwork.rating }} of 5
          </dd>
          <dd v-else class="text-fg-3">Not rated</dd>
          <dt class="text-fg-3">Title</dt>
          <dd class="truncate text-fg">{{ artwork.lettered && artwork.title ? artwork.title : "None painted" }}</dd>
          <dt class="text-fg-3">Shape</dt>
          <dd class="text-fg">{{ SHAPE[artwork.aspect ?? "16:9"] }}</dd>
          <dt class="text-fg-3">Cost</dt>
          <dd class="tnum text-fg">{{ cost }}</dd>
          <dt class="text-fg-3">Made</dt>
          <dd class="text-fg">{{ made }}</dd>
        </dl>

        <p class="mt-3 line-clamp-2 border-t border-line pt-3 text-cap leading-snug text-fg-2">“{{ artwork.prompt.replace(/\s+/g, " ").trim() }}”</p>
      </div>
    </Transition>
  </Teleport>
</template>
