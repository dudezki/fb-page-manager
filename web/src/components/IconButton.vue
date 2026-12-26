<script setup lang="ts">
/**
 * An icon-only button with its name as a tooltip (hover or keyboard focus) and as its accessible label.
 * The tooltip opens below, or above with `side="top"` for buttons near the bottom of the screen; `align="end"` pins it
 * to the right edge for buttons near the right side. `small` fits the reply box and message rows: 32px, 44px on phones.
 */
defineProps<{ label: string; disabled?: boolean; danger?: boolean; align?: "center" | "end"; side?: "top" | "bottom"; small?: boolean; pressed?: boolean }>();
defineEmits<{ click: [e: MouseEvent] }>();
</script>

<template>
  <span class="group/tip relative inline-flex">
    <button
      type="button"
      class="grid place-items-center text-fg-2 transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
      :class="[danger ? 'hover:text-bad focus-visible:text-bad' : 'hover:text-fg', small ? 'size-8 rounded-md max-md:size-[44px]' : 'size-10']"
      :aria-label="label"
      :aria-expanded="pressed"
      :disabled="disabled"
      @click="$emit('click', $event)"
    >
      <slot />
    </button>
    <span
      class="pointer-events-none absolute z-30 rounded-md bg-raised px-2 py-1 text-cap whitespace-nowrap text-fg opacity-0 shadow-lg ring-1 ring-line-strong transition-opacity duration-150 group-hover/tip:opacity-100 group-has-[:focus-visible]/tip:opacity-100 motion-reduce:transition-none"
      :class="[align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2', side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5']"
      aria-hidden="true"
      >{{ label }}</span
    >
  </span>
</template>
