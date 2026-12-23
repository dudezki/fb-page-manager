<script setup lang="ts">
import { useAppStore } from "../../stores/app";
import Icon from "../Icon.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";

/**
 * A movie while it loads, block for block the size of BatchView for a movie that is still being worked on: the two
 * composer panels, Files, When to post (super admin) and the action bar. Labels are the real ones. Buttons are 32px
 * (28px for small ones) and 44px on phones, like `.btn`.
 */
const store = useAppStore();
</script>

<template>
  <SkeletonRegion label="Loading the movie…">
    <p class="mb-3 text-small text-fg-3">
      <span class="inline-flex items-center gap-1 max-md:-ml-1 max-md:h-11 max-md:text-body"><Icon name="chevron-left" :size="18" /> Uploads</span>
    </p>
    <header class="mb-6 flex flex-wrap items-center gap-3 max-md:mb-4 max-md:gap-x-2 max-md:gap-y-1.5">
      <div class="min-w-0 flex-1 max-md:order-2 max-md:basis-full"><BoneLine :line="28" class="w-[min(520px,80%)]" /></div>
      <span class="bone h-[22px] w-12 rounded-full" />
      <BoneLine :line="16" class="w-36 max-md:order-3 max-md:basis-full" />
    </header>

    <div class="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div class="min-w-0 space-y-5">
        <section class="panel space-y-5 p-5">
          <div class="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <p class="label">Title</p>
              <span class="bone h-[38px] rounded-md" />
              <BoneLine :line="16" class="mt-1 w-20" />
            </div>
            <div>
              <p class="label">Post as</p>
              <span class="bone h-[38px] rounded-md max-md:h-12 sm:w-[110px]" />
            </div>
          </div>
          <div>
            <p class="label">Facebook Page</p>
            <span class="bone h-[38px] rounded-md max-md:h-[40.5px]" />
          </div>
          <div>
            <p class="label">Your description</p>
            <!-- A text box leaves 5.5px under itself (the line's descender room); the bones keep it. -->
            <div class="pb-[5.5px]"><span class="bone h-[96px] rounded-md" /></div>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              <span class="bone h-[32px] w-[138px] rounded-md max-md:h-[44px]" />
              <BoneLine :line="16" class="w-56 max-md:basis-full" />
            </div>
          </div>
        </section>
        <section class="panel space-y-4 p-5">
          <!-- Phones: the caption tools wrap onto two rows of 44px buttons. -->
          <div class="flex min-h-[32px] items-center gap-2 max-md:min-h-[95px] max-md:items-start">
            <p class="label mb-0 flex-1 max-md:mt-[12px]">Caption</p>
            <span v-for="w in ['w-20', 'w-20', 'w-[70px]', 'w-[108px]']" :key="w" class="bone h-5 max-md:hidden" :class="w" />
          </div>
          <div class="pb-[5.5px]"><span class="bone h-[200px] rounded-md" /></div>
          <BoneLine :line="16" class="-mt-2 w-48" />
          <div>
            <p class="label">Hashtags</p>
            <span class="bone h-[36px] rounded-md" />
          </div>
          <div class="flex min-h-8 items-center gap-3 max-md:min-h-11">
            <span class="bone h-5 w-9 shrink-0 rounded-full" />
            <BoneLine :line="18" class="w-80 max-w-full" />
          </div>
        </section>
      </div>

      <aside class="min-w-0 space-y-5">
        <section class="panel p-4">
          <h2 class="mb-3 text-section font-semibold">Files</h2>
          <span class="bone aspect-video w-full rounded-md" />
          <div class="mt-3 space-y-1.5">
            <div v-for="i in 2" :key="i" class="flex justify-between gap-2"><BoneLine :line="16" class="w-32" /><BoneLine :line="16" class="w-20" /></div>
          </div>
          <span class="bone mt-3 h-8 w-[134px] rounded-md max-md:h-[44px]" />
          <div class="mt-3">
            <BoneLine :line="19.5" class="mb-1.5 w-28" />
            <div class="grid grid-cols-3 gap-1.5">
              <span v-for="i in 3" :key="i" class="bone h-8 rounded-md max-md:h-[44px]" />
            </div>
          </div>
        </section>
        <section v-if="store.isOwner" class="panel p-4">
          <h2 class="text-section font-semibold">When to post</h2>
          <span class="bone mt-3 h-[35px] rounded-md max-md:h-[42px]" />
          <BoneLine :line="16" class="mt-3 mb-1.5 w-44" />
          <div class="space-y-1.5">
            <span v-for="i in 3" :key="i" class="bone h-[46.5px] rounded-md" />
          </div>
          <p class="label mt-3">Or pick a time</p>
          <span class="bone h-[38px] rounded-md" />
        </section>
        <span v-else class="bone h-[52px] rounded-md" />
        <span class="bone h-8 w-[130px] rounded-md max-md:h-[44px]" />
      </aside>
    </div>

    <!-- The action bar, pinned to the bottom like the loaded one. -->
    <div
      class="sticky bottom-0 z-20 -mx-4 mt-6 flex flex-wrap items-center gap-3 border-t border-line bg-app/95 px-4 py-3 max-md:-mb-6 max-md:gap-x-2.5 max-md:gap-y-2 max-md:bg-sidebar/95 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))] md:-mx-6 md:px-6 lg:-mx-8 lg:px-8"
    >
      <span class="flex-1 max-md:basis-full" />
      <span class="bone h-[32px] w-[89px] rounded-md max-md:h-[44px] max-md:flex-1" />
      <span v-if="store.isOwner" class="bone h-[32px] w-[174px] rounded-md max-md:h-[44px] max-md:flex-[1.4]" />
    </div>
  </SkeletonRegion>
</template>
