<script setup lang="ts">
import { computed } from "vue";
import type { ModelRatings, TextModel } from "../../api";
import { modelSpeeds, PRIVACY_NOTE, seconds } from "../../lib/aiModels";
import Icon from "../Icon.vue";
import ModelLogo from "../ModelLogo.vue";

/** Everything about one text model that the picker's one-line row leaves out (Figma 50). Only lines with a value show. */
const props = defineProps<{ model: TextModel; rating?: ModelRatings[string] }>();

const facts = computed(() => {
  const m = props.model;
  const speed = modelSpeeds.value?.speeds[m.id];
  const own = modelSpeeds.value?.own[m.id];
  const rows: [string, string][] = [];
  if (m.free) rows.push(["Price", "Free"]);
  else if (m.price) rows.push(["Price in", `${m.price.in} per 1M tokens`], ["Price out", `${m.price.out} per 1M tokens`]);
  if (speed?.startMs) rows.push(["Starts answering in", seconds(speed.startMs)]);
  if (speed?.tokensPerSecond) rows.push(["Writes", `${Math.round(speed.tokensPerSecond)} tokens a second`]);
  if (speed && !speed.startMs && !speed.tokensPerSecond) rows.push(["Speed", "Not measured in the last hour"]);
  if (own) rows.push(["Your requests", `${seconds(own.ms)}${own.count > 1 ? " typical" : ""} · ${own.count} so far`]);
  if (props.rating) rows.push(["Rating", `${props.rating.average.toFixed(1)} of 5 · ${props.rating.count} ${props.rating.count === 1 ? "caption" : "captions"}`]);
  return rows;
});
</script>

<template>
  <div class="w-[300px] overflow-y-auto overscroll-contain rounded-lg border border-line-strong bg-raised p-3.5 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]">
    <div class="flex items-center gap-2.5">
      <ModelLogo :provider="model.owner" :size="30" />
      <div class="min-w-0">
        <p class="text-small font-medium break-words text-fg">{{ model.name }}</p>
        <p class="text-cap break-all text-fg-3">{{ model.id }}</p>
      </div>
    </div>
    <p v-if="model.description" class="mt-3 text-cap text-fg-2">{{ model.description }}</p>
    <p v-if="model.privacy" class="mt-3 flex gap-1.5 text-cap text-warn"><Icon name="alert" :size="14" class="mt-px" />{{ PRIVACY_NOTE[model.privacy] }}</p>
    <dl v-if="facts.length" class="mt-3 space-y-1.5 border-t border-line pt-3 text-cap">
      <div v-for="[label, value] in facts" :key="label" class="flex justify-between gap-3">
        <dt class="text-fg-3">{{ label }}</dt>
        <dd class="tnum text-right font-medium text-fg">{{ value }}</dd>
      </div>
    </dl>
  </div>
</template>
