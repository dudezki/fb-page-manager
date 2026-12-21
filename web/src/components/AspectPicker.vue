<script setup lang="ts">
import { useId } from "vue";
import { bestShape, shapeNote, SHAPES } from "../lib/shapes";
import type { Aspect } from "../lib/cropImage";

/** Shape radiogroup for a thumbnail, with Facebook's own shape for the video type marked "best". */
const props = defineProps<{ kind: string; disabled?: boolean }>();
const model = defineModel<Aspect>({ required: true });
const id = useId();

const best = () => bestShape(props.kind);
</script>

<template>
  <div>
    <span :id="id" class="label mb-1.5 block">Shape</span>
    <div role="radiogroup" :aria-labelledby="id" class="grid grid-cols-4 gap-2">
      <button
        v-for="o in SHAPES"
        :key="o.id"
        type="button"
        role="radio"
        :aria-checked="model === o.id"
        :disabled="disabled"
        class="flex items-center gap-2 rounded-md border px-2.5 py-2 text-left transition-colors disabled:opacity-50"
        :class="model === o.id ? 'border-accent bg-accent/10' : 'border-line hover:border-line-strong'"
        @click="model = o.id"
      >
        <span class="grid size-5 shrink-0 place-items-center" aria-hidden="true">
          <span
            class="block rounded-[2px] border-[1.5px]"
            :class="model === o.id ? 'border-accent' : 'border-fg-3'"
            :style="{ width: `${o.w}px`, height: `${o.h}px` }"
          />
        </span>
        <span class="min-w-0 leading-tight">
          <span class="tnum block text-small font-medium text-fg">{{ o.id }}</span>
          <span class="block truncate text-cap text-fg-3">{{ o.hint }}<template v-if="o.id === best()"> · best</template></span>
        </span>
      </button>
    </div>
    <p v-if="model !== best()" class="mt-1.5 text-cap text-fg-3">
      {{ shapeNote(kind) }}
    </p>
  </div>
</template>
