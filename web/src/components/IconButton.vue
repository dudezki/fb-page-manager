<script setup lang="ts">
/**
 * An icon-only button with its name as a tooltip (hover or keyboard focus) and as its accessible label.
 * The tooltip opens below; `align="end"` pins it to the right edge for buttons near the right side.
 */
defineProps<{ label: string; disabled?: boolean; danger?: boolean; align?: "center" | "end"; pressed?: boolean }>();
defineEmits<{ click: [e: MouseEvent] }>();
</script>

<template>
  <span class="group/tip relative inline-flex">
    <button
      type="button"
      class="grid size-10 place-items-center text-fg-2 transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
      :class="danger ? 'hover:text-bad focus-visible:text-bad' : 'hover:text-fg'"
      :aria-label="label"
      :aria-expanded="pressed"
      :disabled="disabled"
      @click="$emit('click', $event)"
    >
      <slot />
    </button>
    <span
      class="pointer-events-none absolute top-full z-30 mt-1.5 rounded-md bg-raised px-2 py-1 text-cap whitespace-nowrap text-fg opacity-0 shadow-lg ring-1 ring-line-strong transition-opacity duration-150 group-hover/tip:opacity-100 group-has-[:focus-visible]/tip:opacity-100 motion-reduce:transition-none"
      :class="align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2'"
      aria-hidden="true"
      >{{ label }}</span
    >
  </span>
</template>
