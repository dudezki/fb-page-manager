<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { CAPABILITIES, CAPABILITY, describe, type AgentStep, type Capability, type Part } from "../../lib/automationApi";
import Icon from "../Icon.vue";
import ListField from "./ListField.vue";

/** One of an Agent's capabilities, or the list to add one from (Figma 61). It takes the step drawer's place beside the canvas. */
const props = defineProps<{ step: AgentStep; part: Part }>();
const emit = defineEmits<{ close: []; attach: [c: Capability]; detach: [c: Capability] }>();

const title = computed(() => (props.part === "add" ? "Add a capability" : CAPABILITY[props.part].name));
const missing = computed(() => CAPABILITIES.filter((c) => !props.step.config.capabilities[c]));
const about = computed(() => {
  if (props.part === "quote") return "Collects these before it hands over. Adds the way out “Quote ready”.";
  if (props.part === "seen") return "The customer sees “Seen” under their message as soon as the Agent takes it.";
  if (props.part === "typing") return "The customer sees “typing…” while the Agent writes. It stops if no reply is coming.";
  return props.part === "add" ? "" : `${CAPABILITY[props.part].about}.`;
});
const removable = computed(() => props.part !== "add");

const drawer = ref<HTMLElement | null>(null);
const options = () => [...drawer.value!.querySelectorAll<HTMLElement>("[data-capability]")];
onMounted(() => (options()[0] ?? drawer.value)?.focus({ preventScroll: true }));
function pick(c: Capability, i: number) {
  emit("attach", c);
  // The keyboard goes on to the one that took its place in the list.
  requestAnimationFrame(() => drawer.value && (options()[i] ?? options()[i - 1])?.focus({ preventScroll: true }));
}
function onKey(e: KeyboardEvent) {
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  const at = options().indexOf(document.activeElement as HTMLElement);
  if (e.key === "Escape") emit("close");
  else if (by && at >= 0) options()[Math.min(options().length - 1, Math.max(0, at + by))]!.focus();
  else if ((e.key === "Delete" || e.key === "Backspace") && e.target === drawer.value && removable.value) emit("detach", props.part as Capability);
  else return;
  e.preventDefault();
}
</script>

<template>
  <aside ref="drawer" tabindex="-1" :aria-label="title" class="flex w-[334px] shrink-0 flex-col border-l border-line-strong bg-raised outline-none" @keydown="onKey">
    <header class="flex h-12 shrink-0 items-center gap-2 pr-3 pl-[18px]">
      <h2 class="flex-1 text-section font-semibold">{{ title }}</h2>
      <button type="button" class="btn btn-ghost size-8 p-0" aria-label="Close" @click="emit('close')"><Icon name="x" /></button>
    </header>
    <div class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4 [scrollbar-width:thin]">
      <template v-if="part === 'add'">
        <p class="px-[18px] text-small text-fg-2">For “{{ describe(step, { modelOf: (m) => m }).title }}”</p>
        <ul class="mt-3.5" aria-label="Capabilities">
          <li v-for="(c, i) in missing" :key="c">
            <button type="button" :data-capability="c" class="grid w-full grid-cols-[16px_minmax(0,1fr)] gap-x-3 px-[18px] py-2.5 text-left outline-offset-[-2px] hover:bg-hover" @click="pick(c, i)">
              <Icon :name="CAPABILITY[c].icon" :size="16" class="mt-0.5 text-fg-2" />
              <span class="text-small font-medium text-fg">{{ CAPABILITY[c].name }}</span>
              <span class="col-start-2 text-cap text-fg-2">{{ CAPABILITY[c].about }}</span>
            </button>
          </li>
        </ul>
        <p class="mt-3 px-[18px] text-cap text-fg-3">Only what the Agent doesn’t have yet is listed. When it has everything, the + goes away.</p>
      </template>
      <div v-else class="space-y-4 px-[18px]">
        <p v-if="part === 'quote' && !step.config.details.length" class="flex gap-2 text-small text-warn"><Icon name="alert" :size="14" class="mt-0.5" />List at least one detail to collect.</p>
        <p class="text-small text-fg-2">{{ about }}</p>
        <ListField v-if="part === 'quote'" v-model="step.config.details" label="Details to collect" hint="One per line." :max="10" :item-max="40" />
      </div>
    </div>
    <footer v-if="removable" class="flex h-11 shrink-0 items-center justify-end border-t border-line px-[18px] text-small">
      <button type="button" class="text-fg-2 hover:text-bad" @click="emit('detach', part as Capability)">Remove capability</button>
    </footer>
  </aside>
</template>
