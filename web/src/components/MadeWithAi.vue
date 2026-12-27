<script setup lang="ts">
import { nextTick, ref, useId } from "vue";

/** Instagram's question about AI, for one video or (`legend`) for all of a Page's movies. */
const props = withDefaults(defineProps<{ value: boolean | null; legend?: string; disabled?: boolean }>(), { legend: "Made or changed with AI?" });
const emit = defineEmits<{ change: [value: boolean] }>();
const id = useId();
const box = ref<HTMLElement | null>(null);
/** The answer may still need a yes, or be refused: the circles go back to what holds. Not by cancelling the click, which makes the browser undo an accepted answer too. */
async function pick(value: boolean) {
  emit("change", value);
  await nextTick();
  box.value?.querySelectorAll("input").forEach((i) => (i.checked = props.value === (i.value === "yes")));
}
</script>

<template>
  <fieldset class="min-w-0" :disabled="disabled">
    <legend class="label">{{ legend }}</legend>
    <div ref="box" class="flex gap-5">
      <label v-for="o in [{ label: 'No', value: false }, { label: 'Yes', value: true }]" :key="o.label" class="flex min-h-7 cursor-pointer items-center gap-2 text-small max-md:min-h-[44px] max-md:text-body">
        <input type="radio" :name="`${id}-ai`" :value="o.value ? 'yes' : 'no'" :checked="value === o.value" class="accent-[var(--color-accent)]" @change="pick(o.value)" />
        {{ o.label }}
      </label>
    </div>
    <slot />
  </fieldset>
</template>
