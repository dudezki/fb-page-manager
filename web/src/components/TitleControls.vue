<script setup lang="ts">
import { useId } from "vue";
import { TITLE_STYLES, type TitleStyle } from "../lib/titleArt";

/** Title text, on/off and poster style for the title drawn on a thumbnail. */
const text = defineModel<string>("text", { required: true });
const show = defineModel<boolean>("show", { required: true });
const style = defineModel<TitleStyle>("titleStyle", { required: true });
const id = useId();
</script>

<template>
  <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
    <label class="min-w-0 flex-1 basis-56">
      <span class="label mb-1 block">Title on image</span>
      <input v-model="text" type="text" maxlength="80" class="field w-full" :disabled="!show" placeholder="Film title" />
    </label>
    <label class="flex items-center gap-2 self-end pb-1.5 text-small text-fg-2">
      <input v-model="show" type="checkbox" class="size-4 accent-[var(--color-accent)]" />
      Show title
    </label>
  </div>
  <div class="mt-3">
    <span :id="id" class="label mb-1 block">Title style</span>
    <div role="radiogroup" :aria-labelledby="id" class="grid grid-cols-4 gap-1.5">
      <button
        v-for="s in TITLE_STYLES"
        :key="s.id"
        type="button"
        role="radio"
        :aria-checked="style === s.id"
        :disabled="!show"
        class="h-10 rounded-md border text-[15px] transition-colors disabled:opacity-40"
        :class="style === s.id ? 'border-accent bg-accent/10 text-fg' : 'border-line bg-surface text-fg-2 hover:border-line-strong hover:text-fg'"
        :style="{ fontFamily: s.family, fontWeight: s.id === 'action' ? 400 : 700, letterSpacing: s.id === 'steel' ? '0.08em' : undefined }"
        @click="style = s.id"
      >
        {{ s.label }}
      </button>
    </div>
  </div>
</template>
