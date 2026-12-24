<script setup lang="ts">
import { ref, watch } from "vue";
import { api, type ThumbnailChange } from "../../api";
import { noteShape } from "../../lib/thumbnailShape";
import Icon from "../Icon.vue";

/**
 * The thumbnail before or after a change, or a plain tile when no copy was kept. The parent sets the size: a fixed
 * tile fills and crops, `whole` shows all of it in a box that takes the picture's own shape (lib/thumbnailShape.ts).
 */
const props = defineProps<{ change: Pick<ThumbnailChange, "id" | "hasBefore" | "hasAfter">; side: "before" | "after"; alt?: string; whole?: boolean }>();
const broken = ref(false);
watch(() => [props.change.id, props.side], () => (broken.value = false));
</script>

<template>
  <span class="relative grid place-items-center overflow-hidden bg-black text-fg-3">
    <!-- Out of the flow: a tall picture must not stretch the box it is fitted into. -->
    <img
      v-if="(side === 'before' ? change.hasBefore : change.hasAfter) && !broken"
      :src="api.thumbnailPicture(change.id, side)"
      :alt="alt ?? ''"
      class="absolute inset-0 size-full"
      :class="whole ? 'object-contain' : 'object-cover'"
      :loading="whole ? 'eager' : 'lazy'"
      @load="noteShape(change.id, side, $event.target as HTMLImageElement)"
      @error="broken = true"
    />
    <Icon v-else name="image" :size="14" />
  </span>
</template>
