<script setup lang="ts">
import { reactive, useId } from "vue";
import type { useInstagramCopy } from "../composables/useInstagramCopy";
import { CAPTION_MAX, captionLength } from "../lib/instagramApi";
import MadeWithAi from "./MadeWithAi.vue";
import Switch from "./Switch.vue";

/** On a movie's page, under "Also post to YouTube": whether it also goes to the Page's Instagram account, as a Reel (Figma 95 B). */
const props = defineProps<{ copy: ReturnType<typeof useInstagramCopy>; pageId: string }>();
const c = reactive(props.copy);
const id = useId();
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
      <div>
        <label :for="`${id}-caption`" class="label">Instagram caption</label>
        <textarea :id="`${id}-caption`" :value="c.caption" class="field min-h-[120px] resize-y leading-relaxed max-md:text-body" @input="c.choose({ caption: ($event.target as HTMLTextAreaElement).value })" />
        <p class="tnum mt-1 text-cap" :class="captionLength(c.caption) > CAPTION_MAX ? 'text-bad' : 'text-fg-3'">
          <template v-if="captionLength(c.caption) > CAPTION_MAX * 0.9">{{ captionLength(c.caption) }} of {{ CAPTION_MAX }}. </template>From the Facebook caption. It can't be changed after posting.
        </p>
      </div>
      <MadeWithAi :value="c.aiGenerated" @change="c.choose({ aiGenerated: $event })">
        <p class="mt-1 text-cap text-fg-3"><template v-if="c.aiGenerated">Instagram shows its AI label. </template>{{ c.cover }}.</p>
      </MadeWithAi>
    </div>
  </section>
</template>
