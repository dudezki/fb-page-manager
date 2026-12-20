<script setup lang="ts">
import { ref } from "vue";

/**
 * 1-5 star rating as a radio group. Click the current star again to clear it.
 * Arrow keys move the rating; the hover preview is mouse-only.
 */
const props = defineProps<{ modelValue: number | null; label: string; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: number | null] }>();
const hover = ref<number | null>(null);

const set = (n: number) => emit("update:modelValue", props.modelValue === n ? null : n);
function onKey(e: KeyboardEvent, n: number) {
  if (e.key === "ArrowRight" || e.key === "ArrowUp") {
    e.preventDefault();
    emit("update:modelValue", Math.min(5, n + 1));
  } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
    e.preventDefault();
    emit("update:modelValue", Math.max(1, n - 1));
  }
}
const lit = (n: number) => n <= (hover.value ?? props.modelValue ?? 0);
</script>

<template>
  <div role="radiogroup" :aria-label="label" class="inline-flex items-center gap-0.5" @mouseleave="hover = null">
    <button
      v-for="n in 5"
      :key="n"
      type="button"
      role="radio"
      :aria-checked="modelValue === n"
      :aria-label="`${n} star${n > 1 ? 's' : ''}`"
      :tabindex="(modelValue ?? 1) === n ? 0 : -1"
      :disabled="disabled"
      class="grid size-7 place-items-center rounded transition-colors hover:bg-hover disabled:opacity-50"
      @mouseenter="hover = n"
      @click="set(n)"
      @keydown="onKey($event, n)"
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path
          d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"
          :fill="lit(n) ? '#f5b942' : 'none'"
          :stroke="lit(n) ? '#f5b942' : 'currentColor'"
          stroke-width="1.6"
          stroke-linejoin="round"
          :class="lit(n) ? '' : 'text-fg-3'"
        />
      </svg>
    </button>
  </div>
</template>
