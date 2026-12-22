<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";

/** A set of tags: picked from `options` (ids), or typed freely without them. */
const model = defineModel<string[]>({ required: true });
const props = defineProps<{ label: string; options?: { value: string; label: string }[] }>();
const left = computed(() => props.options?.filter((o) => !model.value.includes(o.value)) ?? []);
const labelOf = (v: string) => props.options?.find((o) => o.value === v)?.label ?? v;
const add = (v: string) => {
  if (v && !model.value.includes(v)) model.value = [...model.value, v];
};
const typing = ref(false);
const text = ref("");
const input = ref<HTMLInputElement | null>(null);
function start() {
  typing.value = true;
  void nextTick(() => input.value?.focus());
}
function commit() {
  for (const t of text.value.split(",")) add(t.trim().toLowerCase());
  text.value = "";
}
function leave() {
  commit();
  typing.value = false;
}
</script>

<template>
  <div role="group" :aria-label="label">
    <span class="label">{{ label }}</span>
    <div class="flex flex-wrap items-center gap-1.5">
      <span v-for="v in model" :key="v" class="inline-flex h-7 items-center gap-0.5 rounded-full bg-hover pl-2.5 text-small">
        {{ labelOf(v) }}
        <button type="button" class="grid size-7 place-items-center rounded-full text-fg-3 hover:text-fg" :aria-label="`Remove ${labelOf(v)}`" @click="model = model.filter((x) => x !== v)"><Icon name="x" :size="12" /></button>
      </span>
      <Dropdown v-if="options && left.length" class="!h-7 !rounded-full !px-2.5 text-fg-2" model-value="" :options="left" :label="`Add to ${label.toLowerCase()}`" placeholder="Add" @update:model-value="add" />
      <template v-else-if="!options">
        <input
          v-if="typing"
          ref="input"
          v-model="text"
          type="text"
          maxlength="40"
          class="field !h-7 !w-36 !rounded-full !px-2.5 !py-0 text-small"
          :aria-label="`Add to ${label.toLowerCase()}`"
          @keydown.enter.prevent="commit"
          @keydown.esc.stop="((text = ''), (typing = false))"
          @blur="leave"
        />
        <button v-else type="button" class="h-7 rounded-full border border-line-strong px-2.5 text-small text-fg-2 hover:text-fg" @click="start">Add</button>
      </template>
    </div>
  </div>
</template>
