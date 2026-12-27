<script setup lang="ts">
import { computed } from "vue";
import type { ListedPage } from "../api";
import { profileUrl } from "../lib/instagramApi";
import { useAppStore } from "../stores/app";
import FacebookIcon from "./FacebookIcon.vue";
import Icon from "./Icon.vue";
import InstagramIcon from "./InstagramIcon.vue";
import YouTubeIcon from "./YouTubeIcon.vue";

/**
 * "Open <Page> on": the Page on Facebook, and its YouTube channel and Instagram account where it has them (Figma 98 B).
 * One line in the Page menu and in the phone's Page sheet. `menu`: the links are menu items, reached with the arrow keys.
 */
const props = defineProps<{ page: ListedPage; menu?: boolean }>();
const emit = defineEmits<{ opened: [] }>();
const store = useAppStore();

const links = computed(() => {
  const p = props.page;
  const out = [{ key: "facebook", name: "Facebook", href: `https://www.facebook.com/${encodeURIComponent(p.id)}` }];
  // Channels and accounts are the super admin's to see, as on the Page's audience line.
  if (store.isOwner && p.youtube) out.push({ key: "youtube", name: "YouTube", href: `https://www.youtube.com/channel/${encodeURIComponent(p.youtube.id)}` });
  if (store.isOwner && p.instagram) out.push({ key: "instagram", name: "Instagram", href: profileUrl(p.instagram.username) });
  return out;
});
</script>

<template>
  <div class="flex items-center gap-2.5 text-fg-2" :class="menu ? 'px-2 py-[3px] text-small' : 'min-h-12 text-body'">
    <span class="grid w-8 shrink-0 place-items-center" aria-hidden="true"><Icon name="arrow-up-right" /></span>
    <span class="min-w-0 flex-1 truncate" aria-hidden="true">Open {{ page.name }} on</span>
    <a
      v-for="l in links"
      :key="l.key"
      :href="l.href"
      target="_blank"
      rel="noopener noreferrer"
      :role="menu ? 'menuitem' : undefined"
      :tabindex="menu ? -1 : undefined"
      :aria-label="`Open ${page.name} on ${l.name}`"
      :title="l.name"
      class="grid shrink-0 place-items-center rounded-md outline-offset-[-2px] hover:bg-hover focus-visible:bg-hover"
      :class="menu ? 'h-7 w-8' : 'size-11 active:bg-hover'"
      @click="emit('opened')"
    >
      <FacebookIcon v-if="l.key === 'facebook'" />
      <YouTubeIcon v-else-if="l.key === 'youtube'" :width="16" />
      <InstagramIcon v-else />
    </a>
  </div>
</template>
