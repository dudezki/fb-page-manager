<script setup lang="ts">
import { ref, watch } from "vue";
import Icon, { type IconName } from "../Icon.vue";

/** A piece or outfit to pick: its photo, or an icon for its kind while it has none. */
const props = defineProps<{ name: string; image: string | null; icon: IconName; picked: boolean; line?: string | null }>();
defineEmits<{ pick: [] }>();
const broken = ref(false);
watch(
  () => props.image,
  () => (broken.value = false),
);
</script>

<template>
  <button type="button" :aria-pressed="picked" class="group/card min-w-0 text-left outline-none" @click="$emit('pick')">
    <span
      class="relative grid aspect-[4/5] place-items-center overflow-hidden rounded-md border-2 bg-hover/60 text-fg-3 group-hover/card:text-fg-2 group-focus-visible/card:shadow-[0_0_0_2px_var(--color-accent)]"
      :class="picked ? 'border-accent' : 'border-transparent'"
    >
      <img v-if="image && !broken" :src="image" alt="" loading="lazy" class="absolute inset-0 size-full object-cover" @error="broken = true" />
      <Icon v-else :name="icon" :size="48" />
      <span
        v-if="line"
        class="pointer-events-none absolute inset-x-1 bottom-1 rounded bg-app/70 px-2 py-1.5 text-[11px] leading-snug text-fg opacity-0 backdrop-blur-[2px] transition-opacity duration-150 group-hover/card:opacity-100 group-focus-visible/card:opacity-100 motion-reduce:transition-none max-md:hidden"
        aria-hidden="true"
      >
        {{ line }}
      </span>
    </span>
    <span class="mt-1.5 flex items-center gap-1 text-small font-medium" :class="picked ? 'text-accent' : 'text-fg'">
      <span class="truncate">{{ name }}</span>
      <Icon v-if="picked" name="check" :size="14" class="shrink-0" />
    </span>
  </button>
</template>
