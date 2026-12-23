<script setup lang="ts">
/**
 * The post editor's shape while the post loads, sized like a draft in PostView: the image controls and the caption
 * on the left, the Facebook preview on the right. Headings and labels are the real ones.
 */
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";
</script>

<template>
  <SkeletonRegion label="Loading the post…">
    <div class="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div class="flex min-w-0 flex-col gap-4">
        <section class="flex flex-col gap-3">
          <div class="flex items-center justify-between gap-3">
            <h2 class="flex-1 text-section font-semibold">Image</h2>
            <span class="bone h-[28px] w-[207px] rounded-md max-md:h-[38.5px]" />
          </div>
          <!-- Model and shape, then the presets line. -->
          <span class="bone h-[48px] rounded-md" />
          <span class="bone h-[43px] rounded-md" />
          <div>
            <p class="label">Describe the photo</p>
            <!-- A text box leaves 5.5px under itself (the line's descender room); the bones keep it. -->
            <div class="pb-[5.5px]"><span class="bone h-[60px] rounded-md" /></div>
          </div>
          <!-- Character, clothes and background, style: side by side where they fit, like the loaded row. -->
          <div class="flex flex-wrap items-start gap-x-10 gap-y-3">
            <div class="w-[256px] max-w-full">
              <BoneLine :line="19.5" class="mb-2 w-32" />
              <span class="bone h-9 rounded-full max-md:h-[38.5px]" />
            </div>
            <div class="w-[207px] max-w-full">
              <BoneLine :line="19.5" class="mb-2 w-44" />
              <div class="flex gap-4"><span v-for="i in 2" :key="i" class="bone h-[80.75px] w-[42px] rounded-md" /></div>
            </div>
            <div class="w-[271px] max-w-full">
              <BoneLine :line="19.5" class="mb-2 w-10" />
              <span class="bone h-8 rounded-full max-md:h-[38.5px]" />
            </div>
          </div>
        </section>

        <hr class="border-line" />

        <section class="flex flex-col gap-3">
          <div class="flex items-center justify-between gap-3">
            <h2 class="flex-1 text-section font-semibold">Caption</h2>
            <span class="bone h-[32px] w-[127px] rounded-md max-md:h-[44px]" />
          </div>
          <div>
            <p class="label">Your instructions <span class="font-normal text-fg-3">(optional)</span></p>
            <span class="bone h-[38px] rounded-md" />
          </div>
          <div class="pb-[5.5px]"><span class="bone h-[112px] rounded-md" /></div>
          <!-- Phones: the caption tools wrap onto two rows of 44px buttons. -->
          <div class="flex min-h-[32px] items-center gap-2 max-md:min-h-[95px] max-md:items-start">
            <BoneLine :line="16" class="w-24 max-md:mt-[14px]" />
            <span class="flex-1" />
            <span v-for="w in ['w-20', 'w-20', 'w-[70px]', 'w-[108px]']" :key="w" class="bone h-5 max-md:hidden" :class="w" />
          </div>
          <div>
            <p class="label">Hashtags</p>
            <span class="bone h-[38px] rounded-md" />
          </div>
          <div class="flex min-h-8 items-center gap-3 max-md:min-h-11">
            <span class="bone h-5 w-9 shrink-0 rounded-full" />
            <BoneLine :line="18" class="w-80 max-w-full" />
          </div>
        </section>
      </div>

      <aside class="min-w-0">
        <p class="label">Preview</p>
        <div class="overflow-hidden rounded-lg border border-line bg-surface">
          <div class="flex items-center gap-2.5 px-3.5 py-3">
            <span class="bone size-9 shrink-0 rounded-full" />
            <div><BoneLine :line="18" class="w-32" /><BoneLine :line="16" class="w-24" /></div>
          </div>
          <span class="bone aspect-[4/5] w-full rounded-none" />
          <div class="flex justify-between px-3.5 py-2.5"><BoneLine v-for="w in ['w-6', 'w-14', 'w-8']" :key="w" :line="16" :class="w" /></div>
        </div>
      </aside>
    </div>
    <!-- Phones: the room the loaded page keeps clear above its pinned Post button. -->
    <div class="h-20 md:hidden" />
  </SkeletonRegion>
</template>
