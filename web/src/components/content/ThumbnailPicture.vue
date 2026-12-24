<script setup lang="ts">
import { ref, watch } from "vue";
import { api, type ThumbnailChange } from "../../api";
import Icon from "../Icon.vue";

/** The thumbnail before or after a change, or a plain tile when no copy was kept. The parent sets the size. */
const props = defineProps<{ change: Pick<ThumbnailChange, "id" | "hasBefore" | "hasAfter">; side: "before" | "after"; alt?: string; whole?: boolean }>();
const broken = ref(false);
watch(() => [props.change.id, props.side], () => (broken.value = false));
</script>

<template>
  <span class="grid place-items-center overflow-hidden bg-black text-fg-3">
    <img
      v-if="(side === 'before' ? change.hasBefore : change.hasAfter) && !broken"
      :src="api.thumbnailPicture(change.id, side)"
      :alt="alt ?? ''"
      class="size-full"
      :class="whole ? 'object-contain' : 'object-cover'"
      loading="lazy"
      @error="broken = true"
    />
    <Icon v-else name="image" :size="14" />
  </span>
</template>
