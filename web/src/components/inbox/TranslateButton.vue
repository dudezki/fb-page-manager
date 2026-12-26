<script setup lang="ts">
import { computed } from "vue";
import type { Translating } from "../../composables/useTranslations";
import Icon from "../Icon.vue";
import IconButton from "../IconButton.vue";

/**
 * Translates the message beside it, stops that, and hides or shows the result. On desktop it appears while the message
 * (`group/msg`) is hovered or focused, and stays while it has something to say; on touch it is always there.
 */
const props = defineProps<{ job?: Translating }>();
defineEmits<{ press: [] }>();
const working = computed(() => props.job?.state === "working");
const same = computed(() => !!props.job?.result?.same);
const label = computed(() => (working.value ? "Stop translating" : same.value ? "Already in English" : props.job?.open ? "Hide translation" : "Translate"));
</script>

<template>
  <IconButton
    small
    align="end"
    :label="label"
    :disabled="same"
    class="-my-1 shrink-0 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100 motion-reduce:transition-none md:my-0.5"
    :class="{ 'md:[@media(hover:hover)]:opacity-0': !working && !job?.open }"
    @click="$emit('press')"
  >
    <Icon :name="working ? 'x' : 'translate'" :class="working ? 'text-bad' : job?.open ? 'text-accent' : ''" />
  </IconButton>
</template>
