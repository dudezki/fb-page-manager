<script setup lang="ts">
import { reactive } from "vue";
import type { useInstagramCopy } from "../composables/useInstagramCopy";
import InstagramCaption from "./InstagramCaption.vue";
import MadeWithAi from "./MadeWithAi.vue";
import Switch from "./Switch.vue";

/** On a movie's page, under "Also post to YouTube": whether it also goes to the Page's Instagram account, as a Reel (Figma 95 B). */
const props = defineProps<{ copy: ReturnType<typeof useInstagramCopy>; pageId: string }>();
const c = reactive(props.copy);
</script>

<template>
  <section v-if="c.account" class="panel p-4" aria-labelledby="ig-h">
    <div class="flex items-center gap-3">
      <div class="min-w-0 flex-1">
        <h2 id="ig-h" class="text-section font-semibold">Also post to Instagram</h2>
        <p class="truncate text-cap text-fg-3">@{{ c.account.username }}<template v-if="c.on && !c.reason && !c.account.needsReconnect"> · as a Reel</template></p>
      </div>
      <Switch v-if="!c.reason && !c.account.needsReconnect" :on="c.on" :label="`Also post to @${c.account.username} on Instagram`" @change="c.choose({ on: $event })" />
    </div>
    <p v-if="c.account.needsReconnect" class="mt-2 text-small text-warn">
      The Page needs to be reconnected before it can post to Instagram.
      <RouterLink :to="{ name: 'settings-page', params: { pageId }, hash: '#instagram' }" class="font-medium underline">Open settings</RouterLink>
    </p>
    <p v-else-if="c.reason" class="mt-2 text-small text-fg-2">{{ c.reason }}</p>
    <div v-else-if="c.on" class="mt-3 grid grid-cols-[minmax(0,1fr)] gap-3">
      <InstagramCaption :words="copy.words" />
      <MadeWithAi :value="c.aiGenerated" @change="c.choose({ aiGenerated: $event })">
        <p class="mt-1 text-cap text-fg-3"><template v-if="c.aiGenerated">Instagram shows its AI label. </template>{{ c.cover }}. The caption can't be changed after posting.</p>
      </MadeWithAi>
    </div>
  </section>
</template>
