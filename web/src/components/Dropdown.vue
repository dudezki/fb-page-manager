<script setup lang="ts" generic="T extends string">
import { computed, nextTick, onBeforeUnmount, ref, useId } from "vue";
import Icon from "./Icon.vue";

/**
 * The app's dropdown: a button and a floating list (WAI-ARIA listbox). The list sits on the page body, so tables and
 * drawers never clip it, and it opens upward when there is more room above. `grouped` drops the border so several
 * can share one bordered group. `labelAt` puts the label on the button too: before the value, above it, or at the two
 * ends of a full-width row. `placeholder` shows while nothing is chosen. The `mark` slot draws a small picture in front
 * of the value on the button and of each option, such as a platform's mark (Figma 99). `sheet`: on phones the list comes
 * up from the bottom of the screen instead of floating by the button (Figma 104 D).
 */
defineOptions({ inheritAttrs: false }); // they belong on the button, not the floating list
const model = defineModel<T>({ required: true });
const props = defineProps<{ options: readonly { value: T; label: string }[]; label: string; grouped?: boolean; labelAt?: "before" | "above" | "row"; disabled?: boolean; placeholder?: string; sheet?: boolean }>();

const id = useId();
const button = ref<HTMLButtonElement | null>(null);
const list = ref<HTMLElement | null>(null);
const open = ref(false);
const active = ref(0);
const place = ref<Record<string, string>>({});
const asSheet = ref(false);
const current = computed(() => props.options.find((o) => o.value === model.value)?.label ?? props.placeholder ?? "");
let typed = "";
let typedAt = 0;

async function show() {
  asSheet.value = !!props.sheet && window.matchMedia("(max-width: 767px)").matches;
  const r = button.value!.getBoundingClientRect();
  const below = window.innerHeight - r.bottom - 12;
  const up = below < Math.min(280, props.options.length * 36 + 8) && r.top > below;
  const fromRight = r.left + r.width / 2 > window.innerWidth / 2;
  place.value = {
    minWidth: `${r.width}px`,
    maxHeight: `${Math.min(320, up ? r.top - 12 : below)}px`,
    ...(up ? { bottom: `${window.innerHeight - r.top + 4}px` } : { top: `${r.bottom + 4}px` }),
    ...(fromRight ? { right: `${Math.max(8, document.documentElement.clientWidth - r.right)}px` } : { left: `${Math.max(8, r.left)}px` }),
  };
  active.value = Math.max(0, props.options.findIndex((o) => o.value === model.value));
  open.value = true;
  window.addEventListener("pointerdown", outside, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", hide);
  await nextTick();
  reveal();
}
function hide() {
  open.value = false;
  window.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", hide);
}
onBeforeUnmount(hide);
const inside = (n: EventTarget | null) => !!n && (button.value?.contains(n as Node) || list.value?.contains(n as Node));
const outside = (e: Event) => !inside(e.target) && hide();
const onScroll = (e: Event) => e.target !== list.value && hide();
const reveal = () => list.value?.children[active.value]?.scrollIntoView({ block: "nearest" });

function choose(i: number) {
  const o = props.options[i];
  if (o) model.value = o.value;
  hide();
}
function move(to: number) {
  active.value = Math.min(props.options.length - 1, Math.max(0, to));
  void nextTick(reveal);
}
function onKey(e: KeyboardEvent) {
  if (!open.value) {
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      void show();
    }
    return;
  }
  if (e.key === "Tab") return hide();
  if (e.key === "ArrowDown") move(active.value + 1);
  else if (e.key === "ArrowUp") move(active.value - 1);
  else if (e.key === "Home") move(0);
  else if (e.key === "End") move(props.options.length - 1);
  else if (e.key === "Enter" || e.key === " ") choose(active.value);
  else if (e.key === "Escape") {
    e.stopPropagation();
    hide();
  } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
    typed = Date.now() - typedAt > 700 ? e.key : typed + e.key;
    typedAt = Date.now();
    const i = props.options.findIndex((o) => o.label.toLowerCase().startsWith(typed.toLowerCase()));
    if (i >= 0) move(i);
  } else return;
  e.preventDefault();
}
</script>

<template>
  <button
    ref="button"
    v-bind="$attrs"
    type="button"
    role="combobox"
    aria-haspopup="listbox"
    :aria-expanded="open"
    :aria-controls="`${id}-list`"
    :aria-activedescendant="open ? `${id}-${active}` : undefined"
    :aria-label="`${label}: ${current}`"
    :disabled="disabled"
    class="flex min-w-0 items-center gap-2 px-3 text-small font-medium text-fg transition-colors hover:bg-hover disabled:opacity-60"
    :class="[
      labelAt === 'row' ? 'h-[44px] w-full outline-offset-[-2px]' : grouped ? 'outline-offset-[-2px] first:rounded-l-md last:rounded-r-md' : 'rounded-md border border-line-strong',
      labelAt === 'above' ? 'h-[48px] text-left' : labelAt !== 'row' ? 'h-9 max-md:h-[44px]' : '',
    ]"
    @click="open ? hide() : show()"
    @keydown="onKey"
  >
    <span v-if="labelAt === 'above'" class="min-w-0 flex-1">
      <span class="block text-cap font-normal text-fg-2">{{ label }}</span>
      <span class="block truncate">{{ current }}</span>
    </span>
    <template v-else>
      <span v-if="labelAt" class="font-normal text-fg-2" :class="{ 'flex-1 text-left': labelAt === 'row' }">{{ label }}</span>
      <slot name="mark" :value="model" />
      <span class="truncate">{{ current }}</span>
    </template>
    <Icon name="chevron-down" :size="14" class="shrink-0 text-fg-3" :class="{ 'ml-auto': !labelAt }" />
  </button>
  <Teleport to="body">
    <div v-if="open && asSheet" class="fade-in fixed inset-0 z-[70] bg-black/60" aria-hidden="true" />
    <ul
      v-if="open"
      :id="`${id}-list`"
      ref="list"
      role="listbox"
      :aria-label="label"
      class="fixed z-[70] overflow-y-auto border border-line-strong bg-raised"
      :class="asSheet ? 'fade-in inset-x-0 bottom-0 max-h-[70dvh] rounded-t-xl border-x-0 border-b-0 p-2 pb-[calc(8px+env(safe-area-inset-bottom))]' : 'max-w-[calc(100vw-16px)] rounded-lg p-1 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]'"
      :style="asSheet ? undefined : place"
    >
      <li
        v-for="(o, i) in options"
        :id="`${id}-${i}`"
        :key="o.value"
        role="option"
        :aria-selected="o.value === model"
        class="flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-2.5 text-small text-fg max-md:min-h-[44px]"
        :class="{ 'bg-hover': i === active }"
        @pointermove="active = i"
        @click="choose(i)"
      >
        <slot name="mark" :value="o.value" />
        <span class="min-w-0 flex-1 truncate">{{ o.label }}</span>
        <Icon v-if="o.value === model" name="check" :size="14" class="text-accent" />
      </li>
    </ul>
  </Teleport>
</template>
