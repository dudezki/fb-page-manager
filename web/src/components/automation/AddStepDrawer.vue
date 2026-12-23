<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { describe, EXIT_LABEL, exitsOf, KIND, type Exit, type Graph } from "../../lib/automationApi";
import { followedBy, MAX_STEPS, type Adding, type NewKind } from "../../lib/addStep";
import Icon from "../Icon.vue";

/** The steps to choose from after a click on a step's + (Figma 58). It takes the step drawer's place beside the canvas. */
const adding = defineModel<Adding>({ required: true });
const props = defineProps<{ graph: Graph; modelOf: (id: string) => string }>();
const emit = defineEmits<{ close: []; pick: [kind: NewKind] }>();

const ABOUT: Record<NewKind, string> = {
  condition: "Checks the hours, a first message or a tag",
  agent: "Answers with AI, as the Page",
  saved_reply: "Sends one of your saved replies",
  collect: "Asks for the details you list",
  tag: "Puts a tag on the chat",
  note: "Writes a note for the team",
  handover: "Passes the chat to a person. Ends the path",
};
const step = computed(() => props.graph.nodes.find((n) => n.id === adding.value.id)!);
const exits = computed<Exit[]>(() => (adding.value.side === "top" ? [] : exitsOf(step.value)));
/** A hand over ends the path, so it can't go before something. */
const kinds = computed(() => (Object.keys(ABOUT) as NewKind[]).filter((k) => k !== "handover" || !followedBy(props.graph, adding.value)));
const full = computed(() => props.graph.nodes.length >= MAX_STEPS);
const where = computed(() => {
  const title = `“${describe(step.value, props).title}”`;
  if (adding.value.side === "top") return `Before ${title}`;
  return `After ${title}${exits.value.length === 1 && exits.value[0] === "not_sure" ? ", when it isn’t sure" : ""}`;
});

const drawer = ref<HTMLElement | null>(null);
const options = () => [...drawer.value!.querySelectorAll<HTMLElement>("[data-kind]")];
onMounted(() => (options()[0] ?? drawer.value)?.focus({ preventScroll: true }));
function onKey(e: KeyboardEvent) {
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  const at = options().indexOf(document.activeElement as HTMLElement);
  if (e.key === "Escape") emit("close");
  else if (by && at >= 0) options()[Math.min(options().length - 1, Math.max(0, at + by))]!.focus();
  else return;
  e.preventDefault();
}
</script>

<template>
  <aside ref="drawer" tabindex="-1" aria-label="Add a step" class="flex w-[334px] shrink-0 flex-col border-l border-line-strong bg-raised outline-none" @keydown="onKey">
    <header class="flex h-12 shrink-0 items-center gap-2 pr-3 pl-[18px]">
      <h2 class="flex-1 text-section font-semibold">Add a step</h2>
      <button type="button" class="btn btn-ghost size-8 p-0" aria-label="Close" @click="emit('close')"><Icon name="x" /></button>
    </header>
    <div class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4 [scrollbar-width:thin]">
      <p v-if="full" class="px-[18px] text-small text-fg-2">This workflow has {{ MAX_STEPS }} steps, the most it can hold. Delete one to add another.</p>
      <template v-else>
        <p class="line-clamp-3 px-[18px] text-small text-fg-2 wrap-anywhere">{{ where }}</p>
        <fieldset v-if="exits.length > 1" class="mt-3.5 px-[18px]">
          <legend class="label">{{ step.kind === "condition" ? "When the answer is" : "When it is" }}</legend>
          <div class="flex rounded-md border border-line-strong">
            <button
              v-for="x in exits"
              :key="x"
              type="button"
              :aria-pressed="adding.exit === x"
              class="h-8 flex-1 border-line-strong text-small font-medium outline-offset-[-2px] first:rounded-l-[5px] last:rounded-r-[5px] not-first:border-l"
              :class="adding.exit === x ? 'bg-accent-soft text-accent' : 'text-fg-2 hover:bg-hover hover:text-fg'"
              @click="adding = { ...adding, exit: x }"
            >
              {{ EXIT_LABEL[x] }}
            </button>
          </div>
        </fieldset>
        <ul class="mt-3.5" aria-label="Steps">
          <li v-for="k in kinds" :key="k">
            <button type="button" :data-kind="k" class="grid w-full grid-cols-[16px_minmax(0,1fr)] gap-x-3 px-[18px] py-2.5 text-left outline-offset-[-2px] hover:bg-hover" @click="emit('pick', k)">
              <Icon :name="KIND[k].icon" :size="16" class="mt-0.5" :class="k === 'agent' ? 'text-accent' : 'text-fg-2'" />
              <span class="text-small font-medium text-fg">{{ KIND[k].label }}</span>
              <span class="col-start-2 text-cap text-fg-2">{{ ABOUT[k] }}</span>
            </button>
          </li>
        </ul>
      </template>
    </div>
  </aside>
</template>
