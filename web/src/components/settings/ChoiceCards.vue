<script setup lang="ts" generic="T extends string">
// A small radio group drawn as cards: one title and one line of explanation per choice.
defineProps<{ name: string; legend: string; options: readonly { value: T; title: string; desc: string }[] }>();
const model = defineModel<T>({ required: true });
</script>

<template>
  <fieldset class="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] gap-2">
    <legend class="sr-only">{{ legend }}</legend>
    <label
      v-for="o in options"
      :key="o.value"
      class="flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
      :class="model === o.value ? 'border-accent bg-accent-soft' : 'border-line hover:bg-raised/60'"
    >
      <input v-model="model" type="radio" :name="name" :value="o.value" class="mt-1 accent-[var(--color-accent)] focus-visible:outline-none" />
      <span class="min-w-0">
        <span class="block text-small font-medium">{{ o.title }}</span>
        <span class="block text-cap break-words" :class="model === o.value ? 'text-fg-2' : 'text-fg-3'">{{ o.desc }}</span>
      </span>
    </label>
  </fieldset>
</template>
