<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watchEffect } from "vue";
import type { ModelRatings, TextModel } from "../../api";
import { modelSpeeds, modelSpeedsLoading, PRIVACY_NOTE, seconds } from "../../lib/aiModels";
import Icon from "../Icon.vue";
import ModelLogo from "../ModelLogo.vue";

/**
 * The searchable list inside TextModelPicker (Figma 50): one line per model. The rest is in TextModelDetails, which the
 * picker shows for `detail`: the highlighted row where it fits beside the list with a mouse, else the row whose info
 * button was pressed. Settings is not on phones, so there is no phone layout.
 */
const props = defineProps<{ models: TextModel[]; ratings: ModelRatings; picked: string; defaultId: string | null; canMakeDefault?: boolean; infoButtons: boolean }>();
const emit = defineEmits<{ pick: [id: string]; makeDefault: [id: string]; close: []; detail: [model: TextModel | null] }>();

const id = useId();
const searchEl = ref<HTMLInputElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const query = ref("");
const freeOnly = ref(false);
const active = ref(0);
const infoFor = ref<string | null>(null);

const matches = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return props.models.filter((m) => (!freeOnly.value || m.free) && words.every((w) => `${m.name} ${m.id} ${m.owner}`.toLowerCase().includes(w)));
});
/** Recommended first; then the rest, with the model in use on top. */
const groups = computed(() => {
  if (query.value.trim() || freeOnly.value) return [{ title: "", models: matches.value }];
  const rest = matches.value.filter((m) => !m.recommended);
  return [
    { title: "Recommended", models: matches.value.filter((m) => m.recommended) },
    { title: "All models", models: [...rest.filter((m) => m.id === props.picked), ...rest.filter((m) => m.id !== props.picked)] },
  ].filter((g) => g.models.length);
});
const flat = computed(() => groups.value.flatMap((g) => g.models));
const current = computed(() => flat.value[active.value]);
watchEffect(() => emit("detail", props.infoButtons ? (flat.value.find((m) => m.id === infoFor.value) ?? null) : (current.value ?? null)));

/** A model the workspace has used shows its own typical time; any other, how fast Vercel saw it write in the last hour. */
function speed(m: TextModel) {
  const own = modelSpeeds.value?.own[m.id];
  if (own) return { own: true, text: seconds(own.ms), spoken: `typically ${seconds(own.ms).replace(" s", " seconds")} in your requests` };
  const rate = modelSpeeds.value?.speeds[m.id]?.tokensPerSecond;
  return rate ? { own: false, text: `${Math.round(rate)} tok/s`, spoken: `writes ${Math.round(rate)} tokens a second` } : null;
}
const domId = (m: TextModel) => `${id}-${m.id.replace(/[^\w-]/g, "_")}`;
const reveal = () => nextTick(() => current.value && document.getElementById(domId(current.value))?.scrollIntoView({ block: "nearest" }));

onMounted(() => {
  active.value = Math.max(0, flat.value.findIndex((m) => m.id === props.picked));
  searchEl.value?.focus({ preventScroll: true });
  void reveal();
});

function filtered() {
  active.value = 0;
  infoFor.value = null;
  if (listEl.value) listEl.value.scrollTop = 0;
}
function clear() {
  query.value = "";
  freeOnly.value = false;
  filtered();
  searchEl.value?.focus();
}
function onKey(e: KeyboardEvent) {
  const last = flat.value.length - 1;
  if (e.key === "ArrowDown") active.value = Math.min(active.value + 1, last);
  else if (e.key === "ArrowUp") active.value = Math.max(active.value - 1, 0);
  else if (e.key === "Enter") {
    if (current.value && e.shiftKey && props.canMakeDefault) emit("makeDefault", current.value.id);
    else if (current.value) emit("pick", current.value.id);
  } else if (e.key === "Escape") {
    e.stopPropagation();
    emit("close");
  } else return;
  e.preventDefault();
  void reveal();
}
</script>

<template>
  <div class="flex min-h-0 flex-col" @keydown.esc.stop="emit('close')">
    <div class="flex items-center gap-2 border-b border-line pr-2 pl-3">
      <Icon name="search" class="shrink-0 text-fg-3" />
      <input
        ref="searchEl"
        v-model="query"
        type="search"
        role="combobox"
        aria-expanded="true"
        :aria-controls="`${id}-list`"
        :aria-activedescendant="current ? domId(current) : undefined"
        aria-label="Search text models"
        :placeholder="`Search ${models.length} text models`"
        autocomplete="off"
        spellcheck="false"
        class="h-11 min-w-0 flex-1 bg-transparent text-small text-fg outline-none placeholder:text-fg-3"
        @input="filtered"
        @keydown="onKey"
      />
      <button
        type="button"
        class="h-7 shrink-0 rounded-full border px-2.5 text-cap font-medium transition-colors"
        :class="freeOnly ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
        :aria-pressed="freeOnly"
        @click="((freeOnly = !freeOnly), filtered())"
      >
        Free only
      </button>
    </div>

    <div v-if="!flat.length" class="px-4 py-5 text-small text-fg-2" role="status">
      No text model matches{{ query.trim() ? ` “${query.trim()}”` : "" }}.
      <button type="button" class="block pt-1.5 font-medium text-accent hover:underline" @click="clear">Clear search</button>
    </div>
    <div v-else :id="`${id}-list`" ref="listEl" role="listbox" aria-label="Text models" class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
      <div v-for="(g, gi) in groups" :key="g.title" role="group" :aria-label="g.title || 'Results'" :class="{ 'mt-1 border-t border-line pt-1': gi > 0 }">
        <p v-if="g.title" class="px-2 pt-2 pb-1 text-cap text-fg-3" aria-hidden="true">{{ g.title }}</p>
        <div
          v-for="m in g.models"
          :id="domId(m)"
          :key="m.id"
          role="option"
          :aria-selected="m.id === picked"
          class="flex cursor-pointer items-center gap-2.5 rounded-md px-2"
          :class="[m === current && 'bg-hover', infoButtons ? 'py-[7px]' : 'py-[5px]']"
          @mousemove="active = flat.indexOf(m)"
          @mousedown.prevent
          @click="emit('pick', m.id)"
        >
          <ModelLogo :provider="m.owner" :size="30" />
          <span class="flex min-w-0 flex-1 items-center gap-2">
            <span class="truncate text-small font-medium text-fg">{{ m.name }}</span>
            <span v-if="m.id === defaultId" class="shrink-0 rounded bg-accent/15 px-1.5 text-[11px] font-medium text-accent">Default</span>
            <span v-if="ratings[m.id]" class="tnum shrink-0 text-cap text-fg-2" :aria-label="`Rated ${ratings[m.id]!.average.toFixed(1)} of 5 from ${ratings[m.id]!.count} captions`">
              <span class="text-[#f5b942]" aria-hidden="true">★</span> {{ ratings[m.id]!.average.toFixed(1) }} <span class="text-fg-3">({{ ratings[m.id]!.count }})</span>
            </span>
            <template v-if="m.privacy">
              <Icon name="alert" :size="14" class="text-warn" />
              <span class="sr-only">{{ PRIVACY_NOTE[m.privacy] }}</span>
            </template>
          </span>
          <span class="tnum flex w-[70px] shrink-0 items-center gap-1 text-cap" :class="speed(m)?.own ? 'text-fg' : 'text-fg-3'">
            <template v-if="speed(m)">
              <Icon v-if="speed(m)!.own" name="bolt" :size="12" class="text-fg-3" />
              <span aria-hidden="true">{{ speed(m)!.text }}</span>
              <span class="sr-only">, {{ speed(m)!.spoken }},</span>
            </template>
            <span v-else-if="!modelSpeeds && modelSpeedsLoading" class="bone h-2.5 w-10 bg-line-strong!" />
          </span>
          <span class="w-[132px] shrink-0 text-right">
            <span v-if="m.free" class="rounded bg-ok-soft px-1.5 py-px text-[11px] font-medium text-ok">Free</span>
            <span v-else class="tnum text-cap whitespace-nowrap" :class="m.price ? 'text-fg-2' : 'text-fg-3'">{{ m.price ? `${m.price.in} in · ${m.price.out} out` : "Price not listed" }}</span>
          </span>
          <Icon v-if="m.id === picked" name="check" :size="16" class="shrink-0 text-accent" />
          <span v-else class="w-4 shrink-0" aria-hidden="true" />
          <button
            v-if="infoButtons"
            type="button"
            tabindex="-1"
            class="-my-[7px] -mr-2 grid size-[44px] shrink-0 place-items-center rounded-md text-fg-2 hover:text-fg"
            :class="infoFor === m.id && 'text-accent'"
            :aria-label="`About ${m.name}`"
            :aria-pressed="infoFor === m.id"
            @click.stop="infoFor = infoFor === m.id ? null : m.id"
          >
            <Icon name="info" :size="18" />
          </button>
          <span v-if="canMakeDefault" class="grid size-8 shrink-0 place-items-center">
            <Icon v-if="m.id === defaultId" name="star" :size="16" class="fill-current text-[#f5b942]" />
            <button
              v-else
              type="button"
              tabindex="-1"
              class="grid size-full place-items-center rounded text-fg-3 transition-opacity hover:bg-raised hover:text-fg"
              :class="m === current ? 'opacity-100' : 'opacity-0'"
              :aria-label="`Make ${m.name} the default`"
              title="Make default (Shift+Enter)"
              @click.stop="emit('makeDefault', m.id)"
            >
              <Icon name="star" :size="16" />
            </button>
          </span>
        </div>
      </div>
    </div>

    <p class="shrink-0 border-t border-line px-3 py-2 text-cap text-fg-3">Price per 1M tokens · Seconds are your own requests; tok/s is Vercel's last hour</p>
  </div>
</template>
