<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { seconds } from "../../lib/aiModels";
import { clock, modelName, replyCost, signsLine, type ActivityRow } from "../../lib/automationApi";

/**
 * What happened to one message (Figma 53): shown on hover or keyboard focus of its row. The row is the link to the
 * conversation, so the card has no controls and is hidden from screen readers, which get the row's own text.
 */
const props = defineProps<{ row: ActivityRow | null; anchor: HTMLElement | null; open: boolean }>();
const W = 380;
const card = ref<HTMLElement | null>(null);
const pos = ref({ left: 0, top: 0 });
watch(
  () => [props.open, props.anchor, props.row],
  async () => {
    if (!props.open || !props.anchor) return;
    await nextTick();
    const r = props.anchor.getBoundingClientRect();
    const h = card.value?.offsetHeight ?? 320;
    const below = r.bottom + 6 + h <= window.innerHeight - 8;
    pos.value = { left: Math.min(r.left + 360, window.innerWidth - W - 16), top: below ? r.bottom + 6 : Math.max(8, r.top - h - 6) };
  },
  { flush: "post" },
);
const facts = computed(() => {
  const r = props.row;
  if (!r) return [];
  const cost = [replyCost(r.costUsd), r.tokens ? `${r.tokens.toLocaleString()} tokens` : null].filter(Boolean).join(" · ");
  return [
    ["Step", r.step],
    ["Why", r.why],
    ["Used", r.path.find((p) => p.kind === "agent" || p.kind === "collect")?.detail.replace(/^Used: /, "") ?? null],
    [r.mode === "test" ? "Would show" : "Showed them", signsLine(r.path, r.mode === "test" ? "test" : "shown") || [...new Set(r.path.map((p) => p.shown).filter(Boolean))].join(", then ")],
    ["Facebook refused", signsLine(r.path, "refused").replace(", then ", " and ")],
    ["Model", r.provider ? modelName(r.provider) : null],
    ["Cost", cost],
    ["Answered in", r.reply && r.answeredInMs !== null ? `${seconds(r.answeredInMs)} after their message` : null],
  ].filter((x): x is [string, string] => !!x[1]);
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
      <div v-if="open && row" ref="card" aria-hidden="true" class="pointer-events-none fixed z-[60] rounded-[10px] border border-line-strong bg-raised p-3.5 shadow-[0_16px_36px_-8px_rgb(0_0_0/0.55)]" :style="{ left: `${pos.left}px`, top: `${pos.top}px`, width: `${W}px` }">
        <p class="flex items-baseline gap-3"><span class="min-w-0 flex-1 truncate text-small font-medium text-fg">{{ row.who }}</span><span class="tnum text-cap text-fg-3">{{ clock(row.at) }}</span></p>
        <p v-if="row.message" class="mt-2.5 line-clamp-4 rounded-lg border border-line bg-surface px-3 py-2 text-small text-fg wrap-anywhere">{{ row.message }}</p>
        <p v-if="row.reply" class="mt-2.5 line-clamp-6 rounded-lg bg-accent-soft px-3 py-2 text-small whitespace-pre-line text-fg wrap-anywhere">{{ row.reply }}</p>
        <dl v-if="facts.length" class="tnum mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 border-t border-line pt-3 text-cap">
          <template v-for="[k, v] in facts" :key="k"><dt class="text-fg-3">{{ k }}</dt><dd class="text-right text-fg wrap-anywhere">{{ v }}</dd></template>
        </dl>
      </div>
    </Transition>
  </Teleport>
</template>
