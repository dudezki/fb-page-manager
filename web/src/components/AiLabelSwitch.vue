<script setup lang="ts">
/** The AI label switch on posts and uploads: when on, #AIGenerated goes out with the hashtags. */
const on = defineModel<boolean>({ required: true });
defineProps<{ what: string; disabled?: boolean }>();
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="on"
    :disabled="disabled"
    class="flex min-h-8 w-full items-center gap-3 text-left text-small text-fg-2 disabled:opacity-60 max-md:min-h-11"
    @click="on = !on"
  >
    <span
      class="relative h-5 w-9 shrink-0 rounded-full transition-colors duration-150 motion-reduce:transition-none"
      :class="on ? 'bg-accent' : 'bg-line-strong'"
      aria-hidden="true"
    >
      <span
        class="absolute top-0.5 left-0.5 size-4 rounded-full bg-white transition-transform duration-150 motion-reduce:transition-none"
        :class="on ? 'translate-x-4' : ''"
      />
    </span>
    <span class="flex-1"><span class="font-medium text-fg">AI label</span> · Adds #AIGenerated so followers know the {{ what }} is AI-made</span>
  </button>
</template>
