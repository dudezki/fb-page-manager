<script setup lang="ts">
import { ref, useId } from "vue";
import Icon from "./Icon.vue";

/** A list of short texts as chips: type and press Enter or a comma to add, ✕ or Backspace to remove. */
const props = defineProps<{ label: string; /** One of them, for its remove button and the input: "tag". */ noun: string; hint?: string; count?: string; bad?: boolean; /** Cleans one entry, or null when it can't be used. */ clean: (text: string) => string | null; split: RegExp; max: number; disabled?: boolean }>();
const list = defineModel<string[]>({ required: true });
const id = useId();
const typed = ref("");
const input = ref<HTMLInputElement | null>(null);

function add(text: string) {
  const out = [...list.value];
  const left: string[] = [];
  for (const part of text.split(props.split)) {
    if (!part.trim()) continue;
    const c = props.clean(part);
    if (!c || out.length >= props.max) left.push(part.trim());
    else if (!out.some((x) => x.toLowerCase() === c.toLowerCase())) out.push(c);
  }
  if (out.length !== list.value.length) list.value = out;
  // What can't be used stays to be changed.
  typed.value = left.join(" ");
}
function key(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "Enter") {
    e.preventDefault();
    add(typed.value);
  } else if (e.key === "Backspace" && !typed.value && list.value.length) list.value = list.value.slice(0, -1);
}
function type() {
  // A separator typed or pasted finishes the entry before it.
  if (props.split.test(typed.value)) add(typed.value);
}
function remove(i: number) {
  list.value = list.value.filter((_, n) => n !== i);
  input.value?.focus({ preventScroll: true });
}
</script>

<template>
  <div class="min-w-0">
    <div class="mb-1.5 flex items-baseline justify-between gap-3">
      <label :for="id" class="label mb-0">{{ label }}</label>
      <span v-if="count" class="tnum text-cap" :class="bad ? 'text-bad' : 'text-fg-3'">{{ count }}</span>
    </div>
    <div class="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-line-strong bg-app p-1.5 focus-within:border-accent focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_22%,transparent)]" @click.self="input?.focus()">
      <span v-for="(c, i) in list" :key="c" class="flex h-[22px] max-w-full items-center rounded-sm border border-line-strong bg-raised pl-2 text-cap font-medium max-md:h-[46px] max-md:text-small">
        <span class="truncate" :title="c">{{ c }}</span>
        <button type="button" class="grid h-full w-6 shrink-0 place-items-center text-fg-3 hover:text-fg max-md:w-[44px]" :aria-label="`Remove ${noun} ${c}`" :disabled="disabled" @click="remove(i)"><Icon name="x" :size="12" /></button>
      </span>
      <input
        :id="id"
        ref="input"
        v-model="typed"
        class="h-[22px] w-14 min-w-14 flex-1 bg-transparent px-1 text-cap outline-none placeholder:text-fg-3 max-md:h-[44px] max-md:text-body"
        autocomplete="off"
        autocapitalize="off"
        enterkeyhint="done"
        placeholder="Add…"
        :aria-describedby="hint && `${id}-hint`"
        :disabled="disabled"
        @keydown="key"
        @input="type"
        @blur="add(typed)"
      />
    </div>
    <p v-if="hint" :id="`${id}-hint`" class="mt-1 text-cap text-fg-3">{{ hint }}</p>
  </div>
</template>
