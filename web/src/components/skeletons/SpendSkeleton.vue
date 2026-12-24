<script setup lang="ts">
import { computed } from "vue";
import { useAppStore } from "../../stores/app";
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";

/**
 * AI spend while the month loads: the totals, the budget line and controls, "By day" and its 212px chart, then the breakdown.
 * The budget is already known to the app (it drives the warning banner), so the budget cell and line follow it;
 * until it is read, a budget is assumed.
 */
const store = useAppStore();
const hasBudget = computed(() => store.aiBudget?.level !== "none");
// Spent, share of the budget (desktop only), credit left, tokens.
const cells = computed(() => (hasBudget.value ? ["", "max-md:hidden", "", ""] : ["", "", ""]));
const bars = [70, 110, 60, 140, 95, 160, 120, 85, 115, 180, 100, 130, 75, 150, 90, 120];
</script>

<template>
  <SkeletonRegion label="Loading AI spend…">
    <div class="border-y border-line">
      <div class="grid divide-line max-md:divide-y md:auto-cols-fr md:grid-flow-col md:divide-x">
        <div v-for="(c, i) in cells" :key="i" class="px-4 py-3.5" :class="c">
          <BoneLine :line="32" class="w-24" />
          <BoneLine :line="16" class="w-40 max-w-full" />
        </div>
      </div>
      <div v-if="hasBudget" class="border-t border-line px-4 py-3.5">
        <!-- Two pieces, like the loaded line: side by side on desktop, the second wraps under on phones. -->
        <div class="flex flex-wrap justify-between gap-x-3">
          <BoneLine :line="18" class="w-44" />
          <BoneLine :line="18" class="w-52 max-md:!h-[16px]" />
        </div>
        <span class="bone mt-2 h-1.5 rounded-full" />
      </div>
      <!-- The budget controls: one row on desktop; on phones a 2-row-and-Save stack with its note beneath. -->
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4 py-3.5">
        <span class="bone h-[50px] w-[470px] rounded-md max-md:h-[146px] max-md:w-full" />
        <div class="min-w-0 flex-1 basis-60 max-md:min-h-8"><BoneLine :line="16" class="w-80 max-w-full" /></div>
      </div>
    </div>

    <section class="mt-7 max-md:hidden">
      <div class="flex min-h-[30px] items-center gap-x-4">
        <h2 class="text-section font-semibold">By day</h2>
        <span class="bone h-[30px] w-[111px] rounded-md" />
        <span class="flex-1" />
        <BoneLine v-for="i in 4" :key="i" :line="16" class="w-14" />
      </div>
      <div class="mt-3 flex h-[212px] items-end gap-1 border-b border-line px-3 pb-1">
        <div v-for="(h, i) in bars" :key="i" class="flex h-full max-w-14 min-w-0 flex-1 flex-col items-center justify-end">
          <span class="bone w-full max-w-[22px] rounded-b-none" :style="{ height: `${h}px` }" />
          <BoneLine :line="16" class="mt-1 w-3" />
        </div>
      </div>
    </section>

    <section class="mt-7">
      <div class="mb-2 flex items-center justify-between gap-3">
        <h2 class="text-section font-semibold">Where it went</h2>
        <span class="bone h-9 w-[107px] rounded-md max-md:h-[44px]" />
      </div>
      <div class="border-t border-line">
        <div class="flex justify-between border-b border-line px-4 py-2 max-md:hidden"><BoneLine :line="16" class="w-14" /><BoneLine :line="16" class="w-10" /></div>
        <div v-for="i in 4" :key="i" class="flex items-center justify-between gap-4 border-b border-line px-4 py-2.5 max-md:min-h-[56px]">
          <div>
            <BoneLine :line="18" :class="['w-32', 'w-24', 'w-36', 'w-28'][i - 1]" />
            <BoneLine :line="16" class="w-24 md:hidden" />
          </div>
          <BoneLine :line="18" class="w-14" />
        </div>
      </div>
      <p class="px-4 pt-3 text-cap text-fg-3">Counts requests made in this app only.</p>
    </section>
  </SkeletonRegion>
</template>
