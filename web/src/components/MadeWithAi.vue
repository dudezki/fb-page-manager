<script setup lang="ts">
import { useId } from "vue";

/** Instagram's question about AI, for one video or (`legend`) for all of a Page's movies. */
withDefaults(defineProps<{ value: boolean | null; legend?: string; disabled?: boolean }>(), { legend: "Made or changed with AI?" });
const emit = defineEmits<{ change: [value: boolean] }>();
const id = useId();
</script>

<template>
  <fieldset class="min-w-0" :disabled="disabled">
    <legend class="label">{{ legend }}</legend>
    <div class="flex gap-5">
      <label v-for="o in [{ label: 'No', value: false }, { label: 'Yes', value: true }]" :key="o.label" class="flex min-h-7 cursor-pointer items-center gap-2 text-small max-md:min-h-[44px] max-md:text-body">
        <!-- Put back at once: the answer may still need a yes, or be refused. -->
        <input type="radio" :name="`${id}-ai`" :checked="value === o.value" class="accent-[var(--color-accent)]" @click.prevent="value !== o.value && emit('change', o.value)" />
        {{ o.label }}
      </label>
    </div>
    <slot />
  </fieldset>
</template>
