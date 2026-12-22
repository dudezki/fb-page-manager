<script setup lang="ts">
import { computed } from "vue";
import type { OutfitColour } from "../../api";

/** One colour out of a list, or none ("As described" unless `none` says otherwise). */
const model = defineModel<string | null>({ required: true });
const props = defineProps<{ colours: OutfitColour[]; label: string; none?: string }>();
const current = computed(() => props.colours.find((c) => c.id === model.value)?.label ?? props.none ?? "As described");
</script>

<template>
  <div>
    <div class="flex min-h-6 items-center justify-between gap-3 text-cap">
      <span class="font-medium text-fg-2">{{ label }} · {{ current }}</span>
      <button v-if="model" type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="model = null">{{ none ?? "As described" }}</button>
    </div>
    <div class="mt-1 grid grid-cols-12 max-md:grid-cols-6" role="group" :aria-label="label">
      <button
        v-for="c in colours"
        :key="c.id"
        type="button"
        :aria-pressed="model === c.id"
        :aria-label="c.label"
        :title="c.label"
        class="group/dot grid h-7 place-items-center rounded-full max-md:h-[44px]"
        @click="model = c.id"
      >
        <span
          class="block size-[18px] rounded-full border border-line-strong max-md:size-6"
          :class="model === c.id ? 'outline-2 outline-offset-2 outline-accent' : 'group-hover/dot:border-fg-3'"
          :style="{ background: c.hex }"
        />
      </button>
    </div>
  </div>
</template>
