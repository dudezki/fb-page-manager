<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId } from "vue";
import type { TextModelsReply } from "../../api";
import { PRIVACY_NOTE } from "../../lib/aiModels";
import Icon from "../Icon.vue";
import ModelLogo from "../ModelLogo.vue";
import TextModelList from "./TextModelList.vue";

/**
 * Picks the AI Gateway model that writes text (Figma 48), in a Page's settings and in the workspace defaults.
 * An empty value means "the workspace default", which is shown in its place. `make-default` comes from the star in the
 * list and is saved at once by the parent; picking a row only changes this form.
 */
const model = defineModel<string>({ required: true });
const props = defineProps<{ label: string; list: TextModelsReply | null; loading: boolean; defaultId: string | null; canMakeDefault?: boolean }>();
const emit = defineEmits<{ makeDefault: [id: string]; retry: [] }>();

const id = useId();
const trigger = ref<HTMLButtonElement | null>(null);
const menu = ref<HTMLElement | null>(null);
const open = ref(false);
const place = ref<Record<string, string>>({});

const shownId = computed(() => model.value.trim() || props.defaultId || "");
const models = computed(() => props.list?.models ?? null);
const found = computed(() => models.value?.find((m) => m.id === shownId.value));
const rating = computed(() => props.list?.ratings[shownId.value]);
const failed = computed(() => !models.value && !props.loading);
/** Only when the list was read and names it nowhere. */
const gone = computed(() => !!models.value && !!shownId.value && !found.value && !props.list!.others.includes(shownId.value));

function show() {
  const r = trigger.value!.getBoundingClientRect();
  const width = Math.min(640, document.documentElement.clientWidth - 16);
  const below = window.innerHeight - r.bottom - 12;
  const up = below < 420 && r.top - 12 > below;
  place.value = {
    width: `${Math.max(width, r.width)}px`,
    left: `${Math.max(8, Math.min(r.left, document.documentElement.clientWidth - 8 - width))}px`,
    maxHeight: `${Math.min(520, up ? r.top - 12 : below)}px`,
    ...(up ? { bottom: `${window.innerHeight - r.top + 4}px` } : { top: `${r.bottom + 4}px` }),
  };
  open.value = true;
  window.addEventListener("pointerdown", outside, true);
  window.addEventListener("scroll", outside, true);
  window.addEventListener("resize", dismiss);
}
function hide(refocus = true) {
  open.value = false;
  window.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("scroll", outside, true);
  window.removeEventListener("resize", dismiss);
  if (refocus) trigger.value?.focus();
}
const dismiss = () => hide(false);
const inside = (n: EventTarget | null) => n instanceof Node && !!(trigger.value?.contains(n) || menu.value?.contains(n));
const outside = (e: Event) => !inside(e.target) && dismiss();
const onFocusOut = (e: FocusEvent) => e.relatedTarget && !inside(e.relatedTarget) && dismiss();
onBeforeUnmount(dismiss);

function pick(m: string) {
  model.value = m;
  hide();
}
</script>

<template>
  <div>
    <button
      ref="trigger"
      type="button"
      class="flex min-h-[54px] w-full items-center gap-3 rounded-md border border-line-strong bg-app px-2.5 py-1.5 text-left transition-colors hover:bg-surface disabled:cursor-default disabled:hover:bg-app"
      :aria-labelledby="`${id}-label ${id}-value`"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :disabled="!models"
      @click="open ? hide() : show()"
    >
      <span :id="`${id}-label`" class="sr-only">{{ label }}</span>
      <ModelLogo :provider="found?.owner ?? shownId.split('/')[0] ?? ''" :size="30" />
      <span :id="`${id}-value`" class="min-w-0 flex-1">
        <span class="flex items-center gap-2">
          <span class="truncate text-small font-medium text-fg">{{ found?.name ?? (shownId || "Choose a model") }}</span>
          <span v-if="shownId && shownId === defaultId" class="shrink-0 rounded bg-accent/15 px-1.5 text-[11px] font-medium text-accent">Default</span>
          <span v-if="found?.free" class="shrink-0 rounded bg-ok-soft px-1.5 text-[11px] font-medium text-ok">Free</span>
        </span>
        <span v-if="found?.privacy" class="block text-cap text-warn">{{ PRIVACY_NOTE[found.privacy] }}</span>
        <span v-else-if="gone" class="block text-cap text-warn">No longer on AI Gateway</span>
        <span v-else-if="found" class="tnum block truncate text-cap text-fg-3">
          <template v-if="rating"><span class="text-[#f5b942]" aria-hidden="true">★</span> {{ rating.average.toFixed(1) }} ({{ rating.count }}) · </template>{{ found.free ? "No charge" : found.price ? `${found.price} / 1M tokens` : "Price not listed" }}
        </span>
        <span v-else-if="models && shownId" class="block text-cap text-fg-3">On AI Gateway, but not in this list</span>
        <span v-else-if="loading" class="bone mt-1 block h-2.5 w-32" />
      </span>
      <Icon name="chevron-down" class="shrink-0 text-fg-3 transition-transform duration-200 motion-reduce:transition-none" :class="{ 'rotate-180': open }" />
    </button>

    <p v-if="failed" role="status" class="mt-1.5 flex flex-wrap items-center gap-x-2 text-cap text-fg-2">
      <Icon name="alert" :size="14" class="text-warn" /> Couldn't load the list. Your saved model still works.
      <button type="button" class="font-medium text-accent hover:underline" @click="emit('retry')">Try again</button>
    </p>
    <p v-else-if="gone" class="mt-1.5 text-cap text-fg-2">AI writing here will fail until you pick another.</p>

    <!-- On the page body and placed from the button, like Dropdown.vue, so nothing clips it and it stays on screen. -->
    <Teleport to="body">
      <div
        v-if="open && models"
        ref="menu"
        :style="place"
        class="fixed z-60 flex flex-col overflow-hidden rounded-lg border border-line-strong bg-raised shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]"
        @focusout="onFocusOut"
      >
        <TextModelList :models="models" :ratings="list!.ratings" :picked="shownId" :default-id="defaultId" :can-make-default="canMakeDefault" @pick="pick" @make-default="emit('makeDefault', $event)" @close="hide()" />
      </div>
    </Teleport>
  </div>
</template>
