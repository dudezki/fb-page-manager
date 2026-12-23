<script lang="ts">
/** Between two capabilities, from middle to middle. A full row of them and the + fit the room `addStep.ts` keeps under an Agent. */
export const PITCH = 86;
/** How far the row reaches below its Agent's card. */
export const REACH = 226;
</script>

<script setup lang="ts">
import { computed } from "vue";
import { capabilitiesOf, CAPABILITIES, CAPABILITY, type AgentStep, type Capability, type Part } from "../../lib/automationApi";
import Icon from "../Icon.vue";

/**
 * What an Agent may use, drawn under its card (Figma 61): one round node each, and a + for the next. They are part of
 * the Agent's own node, so they move with it and can't be dragged off or shared.
 */
export type Use = "using" | "used" | "off" | /** Facebook did not accept it. */ "refused";
const props = defineProps<{ step: AgentStep; title: string; /** What is open beside the canvas. */ open: Part | null; /** Only to look at. */ preview?: boolean; calm: boolean; /** While a message goes through; null when none does. */ stateOf: (c: Capability) => Use | null }>();
const emit = defineEmits<{ open: [part: Part]; detach: [c: Capability] }>();

const PORT = 116; // the middle of the card
const DROP = 146;
const items = computed(() => {
  const list: Part[] = [...capabilitiesOf(props.step)];
  if (!props.preview && list.length < CAPABILITIES.length) list.push("add");
  return list.map((id, i) => {
    const x = PITCH / 2 + i * PITCH;
    return { id, x, line: `M${PORT} 0 C${PORT} ${DROP / 2} ${x} ${DROP / 2} ${x} ${DROP}`, use: id === "add" ? null : props.stateOf(id), empty: id === "quote" && !props.step.config.details.length };
  });
});
const STROKE: Record<Use, string> = { using: "stroke-accent", used: "stroke-ok", refused: "stroke-warn", off: "stroke-fg-3 opacity-45" };
const RING: Record<Use, string> = { using: "border-accent text-accent", used: "border-ok text-fg ring-1 ring-inset ring-ok", refused: "border-warn text-warn", off: "border-line-strong text-fg-2" };
const SAID: Record<Use, string> = { using: "In use", used: "Used", refused: "Facebook refused it", off: "Not used" };
/** A sign is shown to the customer rather than used. */
const SHOWN: Record<Use, string> = { using: "The customer sees it now", used: "Shown to the customer", refused: SAID.refused, off: "Not shown to the customer" };
const said = (id: Part, use: Use) => (id === "seen" || id === "typing" ? SHOWN : SAID)[use];
const ring = (c: (typeof items.value)[number]) => (c.use ? RING[c.use] : props.open === c.id ? "border-accent text-fg ring-1 ring-inset ring-accent" : c.empty ? "border-warn text-warn" : "at-rest text-fg");
</script>

<template>
  <div v-if="items.length" class="caps">
    <svg width="1" height="1" class="absolute top-0 left-0 overflow-visible" fill="none" aria-hidden="true">
      <path v-for="c in items" :key="c.id" :d="c.line" :class="c.use ? STROKE[c.use] : 'stroke-fg-3'" :stroke-width="c.use === 'used' ? 2 : 1.5" :stroke-dasharray="c.use === 'used' ? undefined : '2 4'" />
      <template v-for="c in items" :key="c.id"><circle v-if="c.use === 'using' && !calm" r="4.5" class="fill-accent"><animateMotion :path="c.line" dur="0.9s" repeatCount="indefinite" calcMode="spline" keyTimes="0;1" keySplines="0.3 0 0.3 1" /></circle></template>
    </svg>
    <span class="port" :class="items.some((c) => c.use === 'using') ? 'bg-accent' : items.some((c) => c.use === 'used') ? 'bg-ok' : 'bg-fg-3'" aria-hidden="true" />
    <span v-if="!items.some((c) => c.use)" class="absolute top-[15px] left-[116px] -translate-x-1/2 bg-app px-1 text-cap whitespace-nowrap text-fg-2" aria-hidden="true">Can use</span>
    <ul :aria-label="`What “${title}” can use`">
      <li v-for="c in items" :key="c.id" class="cap" :class="{ 'opacity-45': c.use === 'off', 'is-open': open === c.id }" :style="{ left: `${c.x - PITCH / 2}px`, top: `${DROP}px`, width: `${PITCH}px` }">
        <span v-if="c.use === 'using'" class="run-ring is-ai" aria-hidden="true" />
        <component
          :is="preview ? 'span' : 'button'"
          :type="preview ? undefined : 'button'"
          :data-cap="`${step.id}:${c.id}`"
          :aria-label="preview ? undefined : c.id === 'add' ? `Add a capability to “${title}”` : `${CAPABILITY[c.id].name}, capability of “${title}”${c.empty ? '. No details to collect yet' : ''}`"
          :aria-pressed="preview ? undefined : open === c.id"
          class="nodrag group flex w-full flex-col items-center gap-1.5"
          @click.stop="!preview && emit('open', c.id)"
          @keydown.enter.stop
          @keydown.space.stop
        >
          <span v-if="c.id === 'add'" class="disc grid size-[44px] place-items-center rounded-full border border-dashed border-accent bg-app text-accent" :class="{ 'bg-accent-soft': open === 'add' }"><Icon name="plus" :size="16" /></span>
          <span v-else class="disc relative grid size-[44px] place-items-center rounded-full border bg-raised transition-colors duration-150" :class="ring(c)"><Icon :name="CAPABILITY[c.id].icon" :size="17" /></span>
          <span class="text-cap whitespace-nowrap" :class="c.id === 'add' ? 'text-accent' : c.use && c.use !== 'off' ? 'text-fg' : c.empty ? 'text-warn' : 'text-fg-2 group-hover:text-fg'">{{ c.id === "add" ? "Add" : CAPABILITY[c.id].name }}</span>
          <span v-if="c.use" class="sr-only">{{ said(c.id, c.use) }}</span>
        </component>
        <span v-if="c.use === 'used' || c.use === 'refused'" class="mark" :class="c.use === 'used' ? 'bg-ok' : 'bg-warn'" aria-hidden="true"><Icon :name="c.use === 'used' ? 'check' : 'alert'" :size="12" /></span>
        <button v-if="!preview && c.id !== 'add'" type="button" class="tool nodrag" :aria-label="`Remove “${CAPABILITY[c.id].name}” from “${title}”`" title="Remove this capability" @click.stop="emit('detach', c.id)" @keydown.stop><Icon name="trash" :size="14" /></button>
      </li>
    </ul>
  </div>
</template>

<style>
/* Only the nodes take the pointer: the lines run under other steps. */
.workflow .caps {
  position: absolute;
  top: 100%;
  left: 0;
  pointer-events: none;
}
.workflow .caps .port {
  position: absolute;
  top: -5px;
  left: 111px;
  width: 10px;
  height: 10px;
  outline: 1.5px solid var(--color-app);
  transform: rotate(45deg);
}
.workflow .cap {
  position: absolute;
  pointer-events: auto;
  transition: opacity 200ms;
}
.workflow .cap > button {
  cursor: pointer;
  outline: none;
}
.workflow .cap > button:focus-visible .disc {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.workflow .cap .at-rest {
  border-color: var(--card-edge);
}
.workflow .cap:hover .at-rest {
  border-color: var(--color-fg-2);
}
.workflow .cap .run-ring {
  inset: -4px auto auto 17px;
  width: 52px;
  height: 52px;
  border-radius: 50%;
}
.workflow .cap .mark {
  top: 28px;
  right: 15px;
  bottom: auto;
}
.workflow .cap .tool {
  position: absolute;
  top: -22px;
  left: 63px;
  opacity: 0;
  transition: opacity 150ms;
}
.workflow .cap:hover .tool,
.workflow .cap:focus-within .tool,
.workflow .cap.is-open .tool {
  opacity: 1;
}
</style>
