<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch, watchEffect } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import { api } from "./api";
import Avatar from "./components/Avatar.vue";
import PageAvatar from "./components/PageAvatar.vue";
import BudgetBanner from "./components/BudgetBanner.vue";
import CountBadge from "./components/CountBadge.vue";
import Drawer from "./components/Drawer.vue";
import Icon, { type IconName } from "./components/Icon.vue";
import NewPostMenu from "./components/NewPostMenu.vue";
import InboxCounts from "./components/InboxCounts.vue";
import SkeletonRegion from "./components/SkeletonRegion.vue";
import UploadRing from "./components/UploadRing.vue";
import YouTubeRing from "./components/YouTubeRing.vue";
import YouTubeIcon from "./components/YouTubeIcon.vue";
import FloatingPlayer from "./components/FloatingPlayer.vue";
import { useSkeleton } from "./composables/useSkeleton";
import { useAppStore } from "./stores/app";
import { useLiveStore } from "./stores/live";
import { useUploadsStore } from "./stores/uploads";
import { useYouTubeStore } from "./stores/youtube";
import { usePlayerStore } from "./stores/player";
import { num } from "./format";
import type { Page } from "./api";
import { isAway, onBack } from "./lib/attention";

const store = useAppStore();
const uploads = useUploadsStore();
const youtube = useYouTubeStore();
const live = useLiveStore();
const player = usePlayerStore();
const route = useRoute();
const router = useRouter();
const pickerOpen = ref(false);
// A reload waits for the sign-in check before any screen can show: bones instead of a blank page.
const booting = ref(true);
void router.isReady().finally(() => (booting.value = false));
const bootSkeleton = useSkeleton(booting);
// The bones are the signed-in app's frame, so a signed-out visitor never sees them.
const bootMeta = router.resolve(window.location.pathname).meta;
const bootsIntoApp = store.wasSignedIn() && !bootMeta.public && !bootMeta.bare;

/** Keeps headers clear of the rings at the top right. */
const ringRoom = computed(() => ["", "md:!pr-20", "md:!pr-36"][(uploads.jobs.length ? 1 : 0) + (youtube.uploads.length ? 1 : 0)]);
watch(() => store.isOwner, (yes) => (yes ? void youtube.check() : youtube.reset()), { immediate: true });
/** The app around the screen; not there on the sign-in screens, nor while saying yes to an AI app. */
const signedIn = computed(() => !route.meta.public && !route.meta.bare && !!store.me);
const nav = computed(() => {
  const items: { to: string; label: string; icon: IconName }[] = [
    { to: "/", label: "Home", icon: "home" },
    { to: "/content", label: "Content", icon: "film" },
  ];
  // Uploads, Posts and Videos are Content; Characters, Page data, People and AI spend live inside Assets, Home and Settings (Figma 72).
  items.push({ to: "/calendar", label: "Calendar", icon: "calendar" }, { to: "/inbox", label: "Inbox", icon: "inbox" });
  if (store.isOwner)
    items.push(
      { to: "/automation", label: "Automation", icon: "bolt" },
      { to: "/assets", label: "Assets", icon: "image" },
      { to: "/settings", label: "Settings", icon: "settings" },
    );
  return items;
});
/** Phones (under 768px): bottom tabs. Detail screens hide them; they have their own sticky action bar. */
const tabs = computed(() => {
  const items: { to: string; label: string; icon: IconName; primary?: boolean }[] = [
    { to: "/", label: "Home", icon: "home" },
    { to: "/content", label: "Content", icon: "film" },
    { to: "/content/upload", label: "New post", icon: "plus", primary: true },
    { to: "/inbox", label: "Inbox", icon: "inbox" },
    { to: "/calendar", label: "Calendar", icon: "calendar" },
  ];
  return items;
});
const showTabs = computed(() => route.name !== "batch" && route.name !== "new-batch" && route.name !== "post" && route.name !== "inbox-thread");
/** Settings, People and Characters are desktop tools; phones get a short note instead. */
const desktopOnly = computed(() => typeof route.name === "string" && (route.name === "users" || route.name === "characters" || route.name === "assets" || route.name === "page-data" || route.name === "audience" || route.name === "ai-integration" || route.name.startsWith("settings")));
/** Screens that fill the main area and set their own insets. */
const edgeToEdge = computed(() => typeof route.name === "string" && (route.name.startsWith("inbox") || route.name.startsWith("automation")));
const sheetOpen = ref(false);
watch(
  () => route.fullPath,
  () => (sheetOpen.value = false),
);
function chooseFromSheet(id: string) {
  store.selectPage(id);
  sheetOpen.value = false;
}
/** Home also owns its Content plan and Audience tabs, which have addresses of their own. */
const isActive = (to: string) =>
  route.path === to || (to === "/" ? route.name === "page-data" || route.name === "audience" : route.path.startsWith(to) && route.name !== "new-batch");
const accountName = computed(() => store.me?.user.name || store.me?.user.email || "");
const pageLabel = computed(() => store.selectedPage?.name ?? (!store.batchesLoaded ? "Loading" : store.isOwner ? "No Page connected" : "No Page assigned"));

let timer: number | undefined;
let ticks = 0;
watch(
  signedIn,
  (on) => {
    window.clearInterval(timer);
    if (!on) return;
    const tick = async () => {
      // A tab nobody looks at asks for nothing more, unless it is busy uploading. The first load always runs: a tab
      // opened in the background would otherwise stay on its placeholders.
      if (store.batchesLoaded && isAway() && !uploads.running.length) return;
      await store.refresh();
      // Facebook uploads left mid-way (reload, or another tab) carry on from here.
      if (store.isOwner) uploads.resume(store.batches);
      // The budget moves slowly: once a minute is enough.
      if (ticks++ % 3 === 0) void store.refreshBudget();
    };
    void tick();
    timer = window.setInterval(() => void tick(), 20_000);
  },
  { immediate: true },
);
const stopOnBack = onBack(() => signedIn.value && void store.refresh());
onUnmounted(() => {
  window.clearInterval(timer);
  stopOnBack();
});

// ---- Live counts: comments and messages waiting, for every Page this person may use ------------
watch(signedIn, (on) => (on ? live.start() : live.stop()), { immediate: true });
onUnmounted(() => live.stop());
watch(
  () => live.accessTick,
  () => void store.refresh(),
);
const waiting = computed(() => live.total(store.selectedPage?.id));
const elsewhere = computed(() => store.pages.some((p) => p.id !== store.selectedPage?.id && live.total(p.id) > 0));
/** What a Page's total is made of; a kind with nothing waiting is left out. */
const split = (id: string) => {
  const { comment, message } = live.of(id);
  return [
    ...(comment ? [{ icon: "comment" as const, text: `${comment} ${comment === 1 ? "comment" : "comments"} to answer` }] : []),
    ...(message ? [{ icon: "message" as const, text: `${message} ${message === 1 ? "chat" : "chats"} waiting` }] : []),
  ];
};
const splitText = (id: string) => split(id).map((x) => x.text).join(", ");
// The browser tab carries the number too, so it is seen from another tab.
watchEffect(() => {
  const n = waiting.value;
  document.title = `${n ? `(${n > 99 ? "99+" : n}) ` : ""}${route.meta.title ? `${String(route.meta.title)} · ` : ""}Page Manager`;
});

/** A contributor's Page taken away while they were on it: say so, once, as the app moves to the next one. */
const lostPage = ref<string | null>(null);
watch(
  () => store.pages,
  (now, before) => {
    if (store.isOwner || !signedIn.value) return;
    const was = before.find((p) => p.id === shownPageId);
    if (was && !now.some((p) => p.id === was.id)) lostPage.value = was.name;
  },
);
let shownPageId: string | undefined;
watch(
  () => store.selectedPage?.id,
  (id) => (shownPageId = id),
  { immediate: true, flush: "post" },
);
watch([() => route.fullPath, signedIn], () => (lostPage.value = null));

async function signOut() {
  await api.logout().catch(() => {});
  uploads.reset();
  youtube.reset();
  player.reset();
  live.stop();
  store.reset();
  await router.push({ name: "login" });
}

/** "12.4K followers"; null when the count is unknown or the Page needs reconnecting. */
/** The selected Page's YouTube channel, for the super admin. */
const channel = computed(() => store.selectedPage?.youtube ?? null);
function pageMeta(p: Page | null | undefined) {
  if (!p) return null;
  if (p.needsReconnect) return "Reconnect needed";
  if (p.followers === null) return null;
  return `${num(p.followers)} ${p.followers === 1 ? "follower" : "followers"}`;
}

// Page menu: opens on the selected Page, arrows move, Esc or a click outside closes.
const pickerRoot = ref<HTMLElement>();
const pickerButton = ref<HTMLButtonElement>();
const menuItems = () => Array.from(pickerRoot.value?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []);

async function openPicker() {
  pickerOpen.value = true;
  await nextTick();
  const items = menuItems();
  (items.find((el) => el.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
}
function closePicker(refocus = true) {
  pickerOpen.value = false;
  if (refocus) pickerButton.value?.focus();
}
function onMenuKey(e: KeyboardEvent) {
  const items = menuItems();
  const i = items.indexOf(document.activeElement as HTMLElement);
  const go = (n: number) => items[(n + items.length) % items.length]?.focus();
  if (e.key === "ArrowDown") go(i + 1);
  else if (e.key === "ArrowUp") go(i - 1);
  else if (e.key === "Home") go(0);
  else if (e.key === "End") go(items.length - 1);
  else if (e.key === "Escape" || e.key === "Tab") return e.key === "Escape" ? closePicker() : closePicker(false);
  else return;
  e.preventDefault();
}
function onDocPointer(e: PointerEvent) {
  if (pickerOpen.value && !pickerRoot.value?.contains(e.target as Node)) closePicker(false);
}
document.addEventListener("pointerdown", onDocPointer);
onUnmounted(() => document.removeEventListener("pointerdown", onDocPointer));

function choose(id: string) {
  store.selectPage(id);
  closePicker();
}
</script>

<template>
  <SkeletonRegion v-if="booting && bootSkeleton && bootsIntoApp" label="Loading Page Manager…">
    <div class="flex min-h-dvh">
      <div class="w-[240px] shrink-0 space-y-3 border-r border-line bg-sidebar px-3 py-4 max-md:hidden">
        <span class="bone h-[54px] rounded-md" />
        <span class="bone h-9 rounded-md" />
        <span v-for="i in 5" :key="i" class="bone h-4 w-28" />
      </div>
      <div class="flex-1 px-8 py-7">
        <span class="bone h-6 w-64" />
        <span class="bone mt-2 h-3 w-80" />
        <span class="bone mt-6 h-24 w-full rounded-lg" />
      </div>
    </div>
  </SkeletonRegion>
  <RouterView v-else-if="!signedIn" />
  <div v-else class="flex min-h-dvh">
    <aside class="sticky top-0 flex h-dvh w-[240px] shrink-0 flex-col border-r border-line bg-sidebar px-3 py-4 max-md:hidden" :class="{ 'z-40': pickerOpen }">
      <!-- The Page and what waits on it, in one outline. A background only under the mouse or while the menu is open (Figma 49). -->
      <div class="rounded-md border border-line">
        <div ref="pickerRoot" class="relative">
          <button
            ref="pickerButton"
            class="flex w-full items-center gap-2.5 px-2 py-2 text-left transition-colors hover:bg-hover"
            :class="[store.selectedPage?.connected ? 'rounded-t-[5px]' : 'rounded-[5px]', { 'bg-hover': pickerOpen }]"
            :aria-expanded="pickerOpen"
            aria-haspopup="menu"
            :aria-label="`Page: ${pageLabel}. Switch Page${elsewhere ? '. Another Page has something waiting' : ''}`"
            @click="pickerOpen ? closePicker() : openPicker()"
            @keydown.down.prevent="openPicker()"
          >
            <PageAvatar v-if="store.selectedPage" :page="store.selectedPage" :size="36" />
            <span v-else-if="!store.batchesLoaded" class="bone size-9 shrink-0 rounded-full" aria-hidden="true" />
            <span v-else class="grid size-9 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="play" :size="14" /></span>
            <span class="min-w-0 flex-1">
              <span v-if="!store.selectedPage && !store.batchesLoaded" class="bone h-3 w-28" aria-hidden="true" />
              <span v-else class="block truncate text-small font-medium text-fg">{{ pageLabel }}</span>
              <span v-if="pageMeta(store.selectedPage)" class="tnum block truncate text-cap" :class="store.selectedPage?.needsReconnect ? 'text-warn' : 'text-fg-3'">{{
                pageMeta(store.selectedPage)
              }}</span>
            </span>
            <!-- Another Page has something waiting: beside the arrows that open it -->
            <span v-if="elsewhere" aria-hidden="true" class="size-2 shrink-0 rounded-full bg-alert" />
            <Icon name="chevrons-up-down" class="text-fg-3" />
          </button>
          <div
            v-if="pickerOpen"
            role="menu"
            aria-label="Switch Page"
            class="absolute inset-x-0 top-full z-20 mt-1.5 rounded-lg border border-line-strong bg-raised p-1 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]"
            @keydown="onMenuKey"
          >
            <p class="px-2 pt-1.5 pb-1 text-cap font-medium text-fg-3" aria-hidden="true">Switch Page</p>
            <button
              v-for="p in store.pages"
              :key="p.id"
              role="menuitemradio"
              :aria-checked="p.id === store.selectedPage?.id"
              tabindex="-1"
              class="group relative flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-offset-[-2px]"
              :class="p.id === store.selectedPage?.id ? 'bg-accent-soft' : 'hover:bg-hover focus-visible:bg-hover'"
              @click="choose(p.id)"
            >
              <PageAvatar :page="p" :size="32" ring="ring-raised" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-small font-medium text-fg">{{ p.name }}</span>
                <span v-if="pageMeta(p)" class="tnum block truncate text-cap" :class="p.needsReconnect ? 'text-warn' : 'text-fg-3'">{{ pageMeta(p) }}</span>
              </span>
              <span v-if="p.youtube" class="shrink-0" role="img" :aria-label="p.youtube.needsReconnect ? 'YouTube needs reconnecting' : 'Has a YouTube channel'" :class="{ 'opacity-50': p.youtube.needsReconnect }"><YouTubeIcon /></span>
              <CountBadge v-if="live.total(p.id)" :n="live.total(p.id)" :label="splitText(p.id)" />
              <span
                v-if="live.total(p.id)"
                aria-hidden="true"
                class="pointer-events-none absolute top-1/2 left-full z-10 ml-3 hidden -translate-y-1/2 flex-col gap-1.5 rounded-md border border-line-strong bg-raised px-2.5 py-2 text-cap whitespace-nowrap text-fg shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)] group-hover:flex group-focus-visible:flex"
              >
                <span v-for="x in split(p.id)" :key="x.icon" class="tnum flex items-center gap-2"><Icon :name="x.icon" class="text-fg-2" />{{ x.text }}</span>
              </span>
            </button>
            <p v-if="!store.pages.length" class="px-2 py-1.5 text-small text-fg-3">{{ pageLabel }}</p>
            <template v-if="store.isOwner">
              <div class="mx-1 my-1 h-px bg-line" role="separator"></div>
              <RouterLink
                to="/settings"
                role="menuitem"
                tabindex="-1"
                class="flex items-center gap-2.5 rounded-md px-2 py-2 text-small text-fg-2 outline-offset-[-2px] hover:bg-hover hover:text-fg focus-visible:bg-hover"
                @click="closePicker(false)"
              >
                <span class="grid w-8 place-items-center"><Icon name="link" /></span> Connect a Page
              </RouterLink>
            </template>
          </div>
        </div>

        <InboxCounts v-if="store.selectedPage?.connected" :page-id="store.selectedPage.id" class="border-t border-line" />
        <!-- The Page's YouTube channel (Figma 89 A): only where it has one. -->
        <RouterLink
          v-if="channel?.needsReconnect"
          :to="{ name: 'settings-page', params: { pageId: store.selectedPage!.id }, hash: '#youtube' }"
          class="flex items-center gap-2 rounded-b-[5px] border-t border-line px-2.5 py-2 text-cap text-warn hover:bg-hover"
        >
          <YouTubeIcon /><span class="min-w-0 flex-1 truncate">Reconnect YouTube</span><span aria-hidden="true" class="size-2 shrink-0 rounded-full bg-warn" />
        </RouterLink>
        <a
          v-else-if="channel"
          :href="`https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`"
          target="_blank"
          rel="noopener noreferrer"
          class="flex items-center gap-2 rounded-b-[5px] border-t border-line px-2.5 py-2 text-cap text-fg-2 hover:bg-hover hover:text-fg"
          :aria-label="`YouTube channel ${channel.handle ?? channel.title}. Open on YouTube`"
        >
          <YouTubeIcon /><span class="min-w-0 flex-1 truncate">{{ channel.handle ?? channel.title }}</span><Icon name="arrow-up-right" :size="14" class="shrink-0 text-fg-3" />
        </a>
      </div>
      <p v-if="live.staleSince && store.selectedPage?.connected" role="status" class="tnum mt-1 flex items-center gap-1.5 px-2 text-cap text-fg-3">
        <Icon name="refresh" :size="14" /> Reconnecting. Counts from {{ live.staleSince }}
      </p>

      <NewPostMenu class="btn btn-primary mt-4 mb-4 w-full justify-center"><Icon name="plus" /> New post</NewPostMenu>

      <nav aria-label="Main" class="flex flex-col gap-0.5">
        <RouterLink
          v-for="item in nav"
          :key="item.to"
          :to="item.to"
          class="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-body text-fg-2 hover:bg-hover hover:text-fg"
          active-class=""
          exact-active-class=""
          :class="{ '!bg-raised !text-fg': isActive(item.to) }"
        >
          <Icon :name="item.icon" :size="18" />
          <span class="flex-1">{{ item.label }}</span>
          <span
            v-if="store.isOwner && item.to === '/content' && store.newBatches.length"
            class="count"
            :aria-label="`${store.newBatches.length} new`"
            >{{ store.newBatches.length }}</span
          >
        </RouterLink>
      </nav>

      <!-- Account -->
      <div class="mt-auto border-t border-line pt-3">
        <p v-if="!store.isOwner && store.me" class="tnum mb-2 px-1.5 text-cap text-fg-3">
          Today: {{ store.me.usage.uploads }}/{{ store.me.user.uploadsPerDay }} uploads · {{ store.me.usage.ai }}/{{ store.me.user.aiPerDay }} AI
        </p>
        <div class="flex items-center gap-2.5 pl-1.5">
          <Avatar :name="accountName" :size="32" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-small font-medium text-fg">{{ accountName }}</span>
            <span class="block text-cap text-fg-3">{{ store.isOwner ? "Super admin" : "Contributor" }}</span>
          </span>
          <span class="group relative">
            <button
              class="grid size-8 place-items-center rounded-md text-fg-3 transition-colors hover:bg-hover hover:text-fg"
              aria-label="Sign out"
              @click="signOut"
            >
              <Icon name="log-out" />
            </button>
            <span
              aria-hidden="true"
              class="pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 rounded-sm border border-line-strong bg-raised px-2 py-1 text-cap font-medium whitespace-nowrap text-fg opacity-0 transition-opacity group-focus-within:opacity-100 hoverable:group-hover:opacity-100"
              >Sign out</span
            >
          </span>
        </div>
      </div>
    </aside>

    <div class="flex min-w-0 flex-1 flex-col">
      <!-- Phones: Page and account in the top bar, main sections as tabs at the bottom. Clear of the upload ring. -->
      <header
        class="sticky top-0 z-30 border-b border-line bg-sidebar/95 px-3 pt-[env(safe-area-inset-top)] backdrop-blur md:hidden"
        :class="{ 'pr-16': uploads.jobs.length }"
      >
        <div class="flex h-14 items-center gap-2">
          <button
            type="button"
            class="-ml-1.5 flex h-[44px] min-w-0 items-center gap-2 rounded-full pr-3 pl-1.5 text-left transition-colors hover:bg-hover active:bg-hover"
            aria-haspopup="dialog"
            :aria-label="`Page: ${pageLabel}. Switch Page or sign out${elsewhere ? '. Another Page has something waiting' : ''}`"
            @click="sheetOpen = true"
          >
            <PageAvatar v-if="store.selectedPage" :page="store.selectedPage" :size="32" />
            <span v-else class="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="play" :size="14" /></span>
            <span class="min-w-0">
              <span class="block truncate text-small font-semibold text-fg">{{ pageLabel }}</span>
              <span
                v-if="pageMeta(store.selectedPage)"
                class="tnum block truncate text-[11px] leading-4"
                :class="store.selectedPage?.needsReconnect ? 'text-warn' : 'text-fg-3'"
                >{{ pageMeta(store.selectedPage) }}</span
              >
            </span>
            <!-- Another Page has something waiting: beside the arrows that open it -->
            <span v-if="elsewhere" aria-hidden="true" class="size-2 shrink-0 rounded-full bg-alert" />
            <Icon name="chevrons-up-down" class="text-fg-3" />
          </button>
          <span class="flex-1" />
          <YouTubeRing bar />
          <InboxCounts v-if="store.selectedPage?.connected" :page-id="store.selectedPage.id" compact />
          <button
            type="button"
            class="grid size-[44px] shrink-0 place-items-center rounded-full"
            aria-haspopup="dialog"
            aria-label="Account and sign out"
            @click="sheetOpen = true"
          >
            <Avatar :name="accountName" :size="36" />
          </button>
        </div>
      </header>
      <nav
        v-if="showTabs"
        aria-label="Main"
        class="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-sidebar/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        <div class="mx-auto flex h-[60px] max-w-[560px] items-stretch px-2">
          <template v-for="t in tabs" :key="t.to">
          <NewPostMenu
            v-if="t.primary"
            class="flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] leading-4 font-medium text-accent"
          >
            <span class="relative grid h-8 w-[52px] place-items-center rounded-2xl bg-accent text-accent-on"><Icon :name="t.icon" :size="22" /></span>
            {{ t.label }}
          </NewPostMenu>
          <RouterLink
            v-else
            :to="t.to"
            :aria-current="isActive(t.to) ? 'page' : undefined"
            class="flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] leading-4"
            :class="t.primary ? 'font-medium text-accent' : isActive(t.to) ? 'font-semibold text-fg' : 'font-medium text-fg-3'"
          >
            <span
              class="relative grid h-8 w-[52px] place-items-center rounded-2xl transition-colors motion-reduce:transition-none"
              :class="t.primary ? 'bg-accent text-accent-on' : isActive(t.to) ? 'bg-accent-soft text-accent' : ''"
            >
              <Icon :name="t.icon" :size="22" />
              <span
                v-if="store.isOwner && t.to === '/content' && store.newBatches.length"
                class="count absolute -top-1 right-0.5"
                :aria-label="`${store.newBatches.length} new`"
                >{{ store.newBatches.length }}</span
              >
            </span>
            {{ t.label }}
          </RouterLink>
          </template>
        </div>
      </nav>
      <Drawer :open="sheetOpen" title="Pages and account" @close="sheetOpen = false">
        <p v-if="live.staleSince" class="tnum mb-3 flex items-center gap-1.5 text-cap text-fg-3"><Icon name="refresh" :size="14" /> Reconnecting. Counts from {{ live.staleSince }}</p>
        <p class="mb-2 text-cap font-medium text-fg-3">Pages</p>
        <div class="space-y-1.5" role="radiogroup" aria-label="Page">
          <button
            v-for="p in store.pages"
            :key="p.id"
            type="button"
            role="radio"
            :aria-checked="p.id === store.selectedPage?.id"
            class="flex min-h-14 w-full items-center gap-3 rounded-xl px-3 py-2 text-left"
            :class="p.id === store.selectedPage?.id ? 'bg-accent-soft' : 'bg-surface active:bg-hover'"
            @click="chooseFromSheet(p.id)"
          >
            <PageAvatar :page="p" :size="36" ring="ring-surface" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-body font-medium text-fg">{{ p.name }}</span>
              <span v-if="pageMeta(p)" class="tnum block truncate text-cap" :class="p.needsReconnect ? 'text-warn' : 'text-fg-3'">{{ pageMeta(p) }}</span>
            </span>
            <span v-if="p.youtube" class="shrink-0" role="img" :aria-label="p.youtube.needsReconnect ? 'YouTube needs reconnecting' : 'Has a YouTube channel'" :class="{ 'opacity-50': p.youtube.needsReconnect }"><YouTubeIcon /></span>
            <CountBadge v-if="live.total(p.id)" :n="live.total(p.id)" :label="splitText(p.id)" />
          </button>
          <p v-if="!store.pages.length" class="rounded-xl bg-surface px-3 py-3 text-small text-fg-3">{{ pageLabel }}</p>
        </div>
        <div class="my-4 h-px bg-line" role="separator"></div>
        <div class="flex items-center gap-3">
          <Avatar :name="accountName" :size="36" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-body font-medium text-fg">{{ accountName }}</span>
            <span class="block text-cap text-fg-3">{{ store.isOwner ? "Super admin" : "Contributor" }}</span>
          </span>
        </div>
        <p v-if="!store.isOwner && store.me" class="tnum mt-3 rounded-xl bg-surface px-3 py-2.5 text-small text-fg-2">
          Today: {{ store.me.usage.uploads }}/{{ store.me.user.uploadsPerDay }} uploads · {{ store.me.usage.ai }}/{{ store.me.user.aiPerDay }} AI
        </p>
        <RouterLink v-if="store.isOwner" to="/calendar" class="mt-3 flex min-h-12 items-center gap-2.5 rounded-xl bg-surface px-3 text-body text-fg active:bg-hover">
          <Icon name="calendar" :size="18" class="text-fg-3" /> Calendar
        </RouterLink>
        <RouterLink v-if="store.isOwner" to="/automation" class="mt-3 flex min-h-12 items-center gap-2.5 rounded-xl bg-surface px-3 text-body text-fg active:bg-hover">
          <Icon name="bolt" :size="18" class="text-fg-3" /> Automation
        </RouterLink>
        <RouterLink v-if="store.isOwner" :to="{ name: 'ai-spend' }" class="mt-3 flex min-h-12 items-center gap-2.5 rounded-xl bg-surface px-3 text-body text-fg active:bg-hover">
          <Icon name="coins" :size="18" class="text-fg-3" /> AI spend
        </RouterLink>
        <p v-if="store.isOwner" class="mt-3 flex items-center gap-2.5 rounded-xl bg-surface px-3 py-2.5 text-small text-fg-2">
          <Icon name="settings" :size="18" class="text-fg-3" /> Settings, People and the AI strategy are on the desktop site.
        </p>
        <button type="button" class="btn btn-secondary mt-4 h-12 w-full justify-center" @click="signOut"><Icon name="log-out" /> Sign out</button>
      </Drawer>
      <div v-if="store.loadError" role="alert" class="notice notice-bad mx-4 mt-4 md:mx-6">
        {{ store.loadError }}
      </div>
      <div v-if="lostPage" role="status" class="notice notice-warn mx-4 mt-4 md:mx-6">You no longer have access to {{ lostPage }}.</div>
      <BudgetBanner v-if="store.isOwner && store.aiBudget && (store.aiBudget.level === 'warn' || store.aiBudget.level === 'over') && route.name !== 'ai-spend'" :budget="store.aiBudget" :class="ringRoom" />
      <!-- While an upload ring shows, keep the banner and page headers clear of it. -->
      <main
        class="mx-auto w-full max-w-[1240px] min-w-0 px-4 pt-4 md:px-6 md:py-6 lg:px-8"
        :class="[showTabs ? 'max-md:pb-[calc(84px+env(safe-area-inset-bottom))]' : 'max-md:pb-6', ringRoom, { '!max-w-none': edgeToEdge }]"
      >
        <section v-if="desktopOnly" class="panel mx-auto max-w-[420px] p-6 text-center md:hidden">
          <span class="mx-auto grid size-12 place-items-center rounded-xl bg-raised text-fg-2"><Icon name="settings" :size="22" /></span>
          <h1 class="mt-4 text-section font-semibold">{{ route.meta.title }} is on the desktop site</h1>
          <p class="mt-1.5 text-small text-fg-2">Open Page Manager on a computer to change settings, Pages and people.</p>
          <RouterLink to="/" class="btn btn-secondary mt-5 h-11 w-full justify-center">Back to Home</RouterLink>
        </section>
        <div :class="{ 'max-md:hidden': desktopOnly }"><RouterView /></div>
      </main>
      <UploadRing />
      <YouTubeRing class="max-md:hidden" :class="uploads.jobs.length ? 'right-[4.75rem]' : 'right-4'" />
      <FloatingPlayer :above-tabs="showTabs" />
    </div>
  </div>
</template>
