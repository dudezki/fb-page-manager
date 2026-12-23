<script setup lang="ts">
/**
 * One line of placeholder text. The box is exactly the line height of the text it stands in for (`line`, in px:
 * 16 for text-cap, 18 for text-small, 20 for text-body and text-section, 28 for text-page, 32 for text-stat), so a
 * skeleton built from these is as tall as the loaded content. Set the width, and any margin, with classes.
 */
defineProps<{ line: number }>();
</script>

<template>
  <span class="flex items-center" :style="{ height: `${line}px` }"><span class="bone w-full" :style="{ height: `${Math.round(line * 0.6)}px` }" /></span>
</template>
