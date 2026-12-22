<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { PhotoPostListItem } from "../api";
import { ago, usd, when } from "../format";
import { modelById } from "../lib/imageModels";

/**
 * Details for a hovered or focused post tile in the Grid and Masonry views, so the tile itself can stay to a
 * caption and one line. Informational only (no controls) and hidden from assistive tech: each tile's own
 * label carries the same facts.
 */
const props = defineProps<{ post: PhotoPostListItem | null; anchor: HTMLElement | null }>();

const W = 300;
const GAP = 10;
const card = ref<HTMLElement | null>(null);
const pos = ref({ left: 0, top: 0 });

async function place() {
  if (!props.post || !props.anchor) return;
  await nextTick();
  const r = props.anchor.getBoundingClientRect();
  const h = card.value?.offsetHeight ?? 220;
  // Beside the tile where there's room, else over its lower half; never off screen.
  const right = r.right + GAP + W <= window.innerWidth - 8;
  const left = right ? r.right + GAP : Math.max(8, r.left - GAP - W);
  const top = Math.min(Math.max(8, r.top), window.innerHeight - h - 8);
  pos.value = { left, top };
}
watch(() => [props.post, props.anchor], place, { flush: "post" });

const label = (id: string) => modelById(id)?.label ?? id;
const made = computed(() => {
  const s = props.post?.summary;
  if (!s || !s.imagesMade) return null;
  return `${s.imagesMade} · ${s.models.map((m) => (s.models.length > 1 ? `${label(m.model)} ×${m.count}` : label(m.model))).join(", ")}`;
});
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-from-class="opacity-0 translate-y-1"
      leave-to-class="opacity-0"
      enter-active-class="transition duration-[120ms] ease-out motion-reduce:transition-none"
      leave-active-class="transition-opacity duration-100 motion-reduce:transition-none"
    >
      <div
        v-if="post"
        ref="card"
        aria-hidden="true"
        class="pointer-events-none fixed z-[60] rounded-[10px] border border-line-strong bg-raised p-3.5 shadow-[0_16px_36px_-8px_rgb(0_0_0/0.55)]"
        :style="{ left: `${pos.left}px`, top: `${pos.top}px`, width: `${W}px` }"
      >
        <p v-if="post.caption.trim() || post.prompt.trim()" class="line-clamp-3 text-small text-fg">{{ (post.caption.trim() || post.prompt.trim()).replace(/\s+/g, " ") }}</p>
        <dl class="mt-2.5 grid grid-cols-[88px_1fr] gap-x-2 gap-y-1.5 text-cap">
          <template v-if="post.status === 'posted'">
            <dt class="text-fg-3">Posted</dt>
            <dd class="tnum text-right text-fg-2">{{ when(post.postedAt) }}</dd>
          </template>
          <template v-else-if="post.status === 'scheduled'">
            <dt class="text-fg-3">Goes live</dt>
            <dd class="tnum text-right text-fg-2">{{ when(post.scheduledFor) }}</dd>
          </template>
          <template v-else>
            <dt class="text-fg-3">Edited</dt>
            <dd class="tnum text-right text-fg-2">{{ ago(post.updatedAt) }}</dd>
          </template>
          <template v-if="post.summary.characterName">
            <dt class="text-fg-3">Character</dt>
            <dd class="truncate text-right text-fg-2">{{ post.summary.characterName }}</dd>
          </template>
          <template v-if="post.summary.byName">
            <dt class="text-fg-3">By</dt>
            <dd class="truncate text-right text-fg-2">{{ post.summary.byName }}</dd>
          </template>
          <template v-if="post.summary.uploaded">
            <dt class="text-fg-3">Photo</dt>
            <dd class="text-right text-fg-2">Uploaded</dd>
          </template>
          <template v-if="made">
            <dt class="text-fg-3">Images made</dt>
            <dd class="text-right text-fg-2">{{ made }}</dd>
          </template>
          <template v-if="post.summary.costUsd !== null">
            <dt class="text-fg-3">AI cost</dt>
            <dd class="tnum text-right font-medium text-fg">{{ usd(post.summary.costUsd) }}</dd>
          </template>
        </dl>
      </div>
    </Transition>
  </Teleport>
</template>
