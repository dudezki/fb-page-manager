<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";

/**
 * Settings forms: real section titles at once, the rest as bones, then the Save bar every settings form ends with.
 * A section is a title, its note (`note` lines of 18px, two unless said, 0 for none) and its controls. Give `body`,
 * the height in px of everything under the note as measured on the loaded form at desktop width, to match a section
 * exactly; without it the controls are `fields` labelled boxes (two unless said), plus a big text box when `tall`.
 */
defineProps<{ label: string; sections: { title: string; fields?: number; tall?: boolean; note?: number; body?: number }[] }>();
</script>

<template>
  <SkeletonRegion :label="label">
    <div class="space-y-8">
      <section v-for="s in sections" :key="s.title" class="border-t border-line pt-8">
        <h2 class="text-section font-semibold">{{ s.title }}</h2>
        <div v-if="s.note !== 0" class="mt-1 max-w-[68ch]">
          <BoneLine v-for="i in s.note ?? 2" :key="i" :line="18" :class="i === (s.note ?? 2) ? 'w-3/5' : ''" />
        </div>
        <span v-if="s.body" class="bone mt-4 max-w-[640px] rounded-md" :style="{ height: `${s.body}px` }" />
        <template v-else>
          <div v-if="s.fields !== 0" class="mt-4 grid max-w-[640px] gap-3 sm:grid-cols-2">
            <div v-for="i in s.fields ?? 2" :key="i">
              <BoneLine :line="19.5" class="mb-1.5 w-24" />
              <span class="bone h-[38px] rounded-md" />
            </div>
          </div>
          <span v-if="s.tall" class="bone mt-4 h-40 max-w-[640px] rounded-md" />
        </template>
      </section>
      <div class="flex items-center border-t border-line py-3"><span class="bone h-[32px] w-28 rounded-md" /></div>
    </div>
  </SkeletonRegion>
</template>
