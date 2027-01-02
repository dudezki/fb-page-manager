<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch, watchEffect } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import { api } from "./api";
import Avatar from "./components/Avatar.vue";
import PageAvatar from "./components/PageAvatar.vue";
import PageRow from "./components/PageRow.vue";
import PageLinks from "./components/PageLinks.vue";
import BudgetBanner from "./components/BudgetBanner.vue";
import Drawer from "./components/Drawer.vue";
import Icon, { type IconName } from "./components/Icon.vue";
import NewPostMenu from "./components/NewPostMenu.vue";
import CountBadge from "./components/CountBadge.vue";
import SkeletonRegion from "./components/SkeletonRegion.vue";
import UploadRing from "./components/UploadRing.vue";
import SendingRing from "./components/SendingRing.vue";
import FloatingPlayer from "./components/FloatingPlayer.vue";
import { useSkeleton } from "./composables/useSkeleton";
import { useAppStore } from "./stores/app";
import { useLiveStore } from "./stores/live";
import { useUploadsStore } from "./stores/uploads";
import { useInstagramStore } from "./stores/instagram";
import { useTodoStore } from "./stores/todo";
import { useYouTubeStore } from "./stores/youtube";
import { usePlayerStore } from "./stores/player";
import { isAway, onBack } from "./lib/attention";

const store = useAppStore();
const uploads = useUploadsStore();
const youtube = useYouTubeStore();
const instagram = useInstagramStore();
/** The rings stand side by side from the right edge, each only while it has something. */
const RING_AT = ["right-4", "right-[4.75rem]", "right-[8.5rem]"];
const ringAt = computed(() => {
  const first = uploads.jobs.length ? 1 : 0;
  return { youtube: RING_AT[first], instagram: RING_AT[first + (youtube.uploads.length ? 1 : 0)] };
});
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
const ringRoom = computed(() => ["", "md:!pr-20", "md:!pr-36", "md:!pr-52"][[uploads.jobs, youtube.uploads, instagram.uploads].filter((l) => l.length).length]);
watch(() => store.isOwner, (yes) => {
  for (const s of [youtube, instagram]) yes ? void s.check() : s.reset();
}, { immediate: true });
/** The app around the screen; not there on the sign-in screens, nor while saying yes to an AI app. */
const signedIn = computed(() => !route.meta.public && !route.meta.bare && !!store.me);
const nav = computed(() => {
  const items: { to: string; label: string; icon: IconName; gap?: boolean }[] = [
    { to: "/", label: "Home", icon: "home" },
    { to: "/content", label: "Content", icon: "film" },
  ];
  // Uploads, Posts and Videos are Content; Characters, Page data, People and AI spend live inside Assets, Home and Settings (Figma 72).
  items.push({ to: "/calendar", label: "Calendar", icon: "calendar" }, { to: "/inbox", label: "Inbox", icon: "inbox" });
  if (store.isOwner)
    items.push(
      // The daily pages above, the setup pages below a small gap (Figma 98).
      { to: "/automation", label: "Automation", icon: "bolt", gap: true },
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
  route.path === to || (to === "/" ? route.name === "page-data" || route.name === "audience" || route.name === "earnings" : route.path.startsWith(to) && route.name !== "new-batch");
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
  useTodoStore().reset();
  player.reset();
  live.stop();
  store.reset();
  await router.push({ name: "login" });
}

/** What waits on the selected Page, as one count on Inbox. The split is its tooltip and what a screen reader hears (Figma 98 D). */
const counts = computed(() => live.of(store.selectedPage?.id));
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const split = computed(() => `${many(counts.value.comment, "comment", "comments")} · ${many(counts.value.message, "message", "messages")}${live.staleSince ? ` · counts from ${live.staleSince}` : ""}`);
const waitingWords = computed(() => `${many(counts.value.comment, "comment", "comments")} to answer, ${many(counts.value.message, "chat", "chats")} waiting`);

/** The one thing the selected Page needs from its owner, as the Page row's second line. Channels and accounts are the super admin's. */
const reconnect = computed(() => {
  const p = store.selectedPage;
  if (!p) return null;
  if (p.needsReconnect) return { what: "Facebook", hash: "" };
  if (store.isOwner && p.youtube?.needsReconnect) return { what: "YouTube", hash: "#youtube" };
  if (store.isOwner && p.instagram?.needsReconnect) return { what: "Instagram", hash: "#instagram" };
  return null;
});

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
      <div class="w-16 shrink-0 space-y-3 border-r border-line bg-sidebar px-3 py-4 wide:w-[240px] max-md:hidden">
        <span class="bone h-12 rounded-md" />
        <span class="bone h-9 rounded-md" />
        <span v-for="i in 5" :key="i" class="bone h-4 w-28 rail:w-10" />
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
    <!-- 240px with names; a 64px rail of icons on narrow windows, each name a tooltip (Figma 98). Above the page, so its menu and tooltips are never under it. -->
    <aside
      class="sticky top-0 flex h-dvh w-16 shrink-0 flex-col border-r border-line bg-sidebar px-3 py-4 wide:w-[240px] max-md:hidden"
      :class="pickerOpen ? 'z-40' : 'z-30'"
    >
      <!-- The Page: its picture, its name and the arrows. A second line only when it needs its owner (Figma 98 C). -->
      <div ref="pickerRoot" class="relative">
        <button
          ref="pickerButton"
          class="relative flex h-12 w-full items-center gap-2.5 rounded-md px-2 text-left transition-colors hover:bg-hover rail:justify-center rail:px-0"
          :class="{ 'bg-hover': pickerOpen }"
          :aria-expanded="pickerOpen"
          aria-haspopup="menu"
          :aria-label="`Page: ${pageLabel}${reconnect ? `. Reconnect ${reconnect.what}` : ''}. Switch Page${elsewhere ? '. Another Page has something waiting' : ''}`"
          @click="pickerOpen ? closePicker() : openPicker()"
          @keydown.down.prevent="openPicker()"
        >
          <PageAvatar v-if="store.selectedPage" :page="store.selectedPage" :size="32" />
          <span v-else-if="!store.batchesLoaded" class="bone size-8 shrink-0 rounded-full" aria-hidden="true" />
          <span v-else class="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="play" :size="14" /></span>
          <span class="min-w-0 flex-1 rail:hidden">
            <span v-if="!store.selectedPage && !store.batchesLoaded" class="bone h-3 w-28" aria-hidden="true" />
            <span v-else class="block truncate text-small font-medium text-fg">{{ pageLabel }}</span>
            <span v-if="reconnect" class="block truncate text-cap text-warn">Reconnect {{ reconnect.what }}</span>
          </span>
          <!-- Another Page has something waiting: beside the arrows that open it -->
          <span v-if="elsewhere" aria-hidden="true" class="size-2 shrink-0 rounded-full bg-alert rail:absolute rail:top-1.5 rail:right-0.5" />
          <Icon name="chevrons-up-down" class="text-fg-3 rail:hidden" />
        </button>
        <!-- Wider than the sidebar, over the page: each Page's name and audience, and what waits in two fixed columns (Figma 91). -->
        <div
          v-if="pickerOpen"
          role="menu"
          aria-label="Switch Page"
          class="absolute top-full left-0 z-20 mt-1.5 w-[440px] max-w-[calc(100vw-1.5rem)] rounded-lg border border-line-strong bg-raised p-1.5 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]"
          @keydown="onMenuKey"
        >
          <!-- What the row's second line asks for, as the menu's first line -->
          <RouterLink
            v-if="reconnect && store.isOwner"
            :to="{ name: 'settings-page', params: { pageId: store.selectedPage!.id }, hash: reconnect.hash }"
            role="menuitem"
            tabindex="-1"
            class="mb-1 flex items-center gap-2.5 rounded-md px-2 py-2 text-small text-warn outline-offset-[-2px] hover:bg-hover focus-visible:bg-hover"
            @click="closePicker(false)"
          >
            <span class="grid w-8 place-items-center"><Icon name="refresh" /></span> Reconnect {{ reconnect.what }}
          </RouterLink>
          <div class="flex items-center gap-2.5 px-2 pt-1 pb-0.5 text-cap text-fg-3" aria-hidden="true">
            <span class="min-w-0 flex-1 font-medium">Switch Page</span>
            <span v-if="store.pages.length" class="flex shrink-0"><span class="w-[76px] text-center">Comments</span><span class="w-[76px] text-center">Messages</span></span>
          </div>
          <!-- More than eight Pages scroll under the headings. Half of the next row shows, and no scrollbar shifts the columns. -->
          <div class="max-h-[440px] space-y-0.5 overflow-y-auto [scrollbar-width:none]">
            <button
              v-for="p in store.pages"
              :key="p.id"
              role="menuitemradio"
              :aria-checked="p.id === store.selectedPage?.id"
              tabindex="-1"
              class="flex w-full items-center gap-2.5 rounded-md px-2 py-[7px] text-left outline-offset-[-2px]"
              :class="p.id === store.selectedPage?.id ? 'bg-accent-soft' : 'hover:bg-hover focus-visible:bg-hover'"
              @click="choose(p.id)"
            >
              <PageRow :page="p" ring="ring-raised" />
            </button>
          </div>
          <p v-if="!store.pages.length" class="px-2 py-1.5 text-small text-fg-3">{{ pageLabel }}</p>
          <div v-if="store.selectedPage || store.isOwner" class="mx-1 my-1 h-px bg-line" role="separator"></div>
          <PageLinks v-if="store.selectedPage" :page="store.selectedPage" menu @opened="closePicker(false)" />
          <RouterLink
            v-if="store.isOwner"
            to="/settings"
            role="menuitem"
            tabindex="-1"
            class="flex items-center gap-2.5 rounded-md px-2 py-2 text-small text-fg-2 outline-offset-[-2px] hover:bg-hover hover:text-fg focus-visible:bg-hover"
            @click="closePicker(false)"
          >
            <span class="grid w-8 place-items-center"><Icon name="link" /></span> Connect a Page
          </RouterLink>
        </div>
      </div>

      <NewPostMenu class="btn btn-primary mt-3 mb-4 w-full justify-center rail:px-0" title="New post"><Icon name="plus" /> <span class="rail:sr-only">New post</span></NewPostMenu>

      <nav aria-label="Main" class="flex flex-col gap-0.5">
        <!-- The current page: a blue, semibold name with no box. The box is only under the mouse. -->
        <RouterLink
          v-for="item in nav"
          :key="item.to"
          :to="item.to"
          class="group relative flex h-9 items-center gap-2.5 rounded-md px-2.5 text-body hover:bg-hover rail:justify-center rail:px-0"
          active-class=""
          exact-active-class=""
          :class="[isActive(item.to) ? 'font-semibold text-accent' : 'text-fg-2 hover:text-fg', { 'mt-3': item.gap }]"
          :aria-current="isActive(item.to) ? 'page' : undefined"
        >
          <Icon :name="item.icon" :size="18" />
          <span class="min-w-0 flex-1 truncate rail:sr-only">{{ item.label }}</span>
          <span
            v-if="store.isOwner && item.to === '/content' && store.newBatches.length"
            class="count rail:absolute rail:-top-1 rail:left-5"
            :aria-label="`${store.newBatches.length} new`"
            >{{ store.newBatches.length }}</span
          >
          <CountBadge v-if="item.to === '/inbox' && waiting" :n="waiting" :label="waitingWords" class="rail:absolute rail:-top-1 rail:left-5" />
          <!-- On the rail: the page's name. On Inbox, at any width: how the count splits. -->
          <span
            aria-hidden="true"
            class="pointer-events-none absolute z-10 rounded-sm border border-line-strong bg-raised px-2 py-1 text-cap font-medium whitespace-nowrap text-fg opacity-0 transition-opacity group-focus-visible:opacity-100 motion-reduce:transition-none hoverable:group-hover:opacity-100 rail:top-1/2 rail:left-full rail:ml-2 rail:-translate-y-1/2 wide:top-full wide:left-2.5 wide:mt-1"
            :class="{ 'wide:hidden': !(item.to === '/inbox' && waiting) }"
          >
            <span class="wide:hidden">{{ item.label }}</span>
            <template v-if="item.to === '/inbox' && waiting"><span class="wide:hidden"> · </span><span class="tnum">{{ split }}</span></template>
          </span>
        </RouterLink>
      </nav>

      <!-- Account -->
      <div class="mt-auto border-t border-line pt-3">
        <p v-if="!store.isOwner && store.me" class="tnum mb-2 px-1.5 text-cap text-fg-3 rail:hidden">
          Today: {{ store.me.usage.uploads }}/{{ store.me.user.uploadsPerDay }} uploads · {{ store.me.usage.ai }}/{{ store.me.user.aiPerDay }} AI
        </p>
        <div class="flex items-center gap-2.5 pl-1.5 rail:flex-col rail:gap-1 rail:pl-0">
          <Avatar :name="accountName" :size="32" />
          <span class="min-w-0 flex-1 rail:sr-only">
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
              class="pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 rounded-sm border border-line-strong bg-raised px-2 py-1 text-cap font-medium whitespace-nowrap text-fg opacity-0 transition-opacity group-focus-within:opacity-100 hoverable:group-hover:opacity-100 rail:left-0 rail:translate-x-0"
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
            :aria-label="`Page: ${pageLabel}${reconnect ? `. Reconnect ${reconnect.what}` : ''}. Switch Page or sign out${elsewhere ? '. Another Page has something waiting' : ''}`"
            @click="sheetOpen = true"
          >
            <PageAvatar v-if="store.selectedPage" :page="store.selectedPage" :size="32" />
            <span v-else class="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="play" :size="14" /></span>
            <span class="min-w-0">
              <span class="block truncate text-small font-semibold text-fg">{{ pageLabel }}</span>
              <span v-if="reconnect" class="block truncate text-cap text-warn">Reconnect {{ reconnect.what }}</span>
            </span>
            <!-- Another Page has something waiting: beside the arrows that open it -->
            <span v-if="elsewhere" aria-hidden="true" class="size-2 shrink-0 rounded-full bg-alert" />
            <Icon name="chevrons-up-down" class="text-fg-3" />
          </button>
          <span class="flex-1" />
          <SendingRing to="youtube" bar />
          <SendingRing to="instagram" bar />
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
              <!-- Comments and messages waiting, where they are answered (Figma 98 E) -->
              <CountBadge v-if="t.to === '/inbox' && waiting" :n="waiting" :label="waitingWords" class="absolute -top-1 right-0.5" />
            </span>
            {{ t.label }}
          </RouterLink>
          </template>
        </div>
      </nav>
      <Drawer :open="sheetOpen" title="Pages and account" @close="sheetOpen = false">
        <p v-if="live.staleSince" class="tnum mb-3 flex items-center gap-1.5 text-cap text-fg-3"><Icon name="refresh" :size="14" /> Reconnecting. Counts from {{ live.staleSince }}</p>
        <div class="mb-1 flex items-center gap-3 px-1 text-fg-3">
          <p class="min-w-0 flex-1 text-cap font-medium">Pages</p>
          <span v-if="store.pages.length" class="flex shrink-0">
            <span class="grid w-11 place-items-center" role="img" aria-label="Comments"><Icon name="comment" /></span>
            <span class="grid w-11 place-items-center" role="img" aria-label="Messages"><Icon name="message" /></span>
          </span>
        </div>
        <div class="space-y-0.5" role="radiogroup" aria-label="Page">
          <button
            v-for="p in store.pages"
            :key="p.id"
            type="button"
            role="radio"
            :aria-checked="p.id === store.selectedPage?.id"
            class="flex min-h-14 w-full items-center gap-3 rounded-lg px-1 py-2.5 text-left"
            :class="p.id === store.selectedPage?.id ? 'bg-accent-soft' : 'active:bg-hover'"
            @click="chooseFromSheet(p.id)"
          >
            <PageRow :page="p" sheet ring="ring-raised" />
          </button>
          <p v-if="!store.pages.length" class="rounded-xl bg-surface px-3 py-3 text-small text-fg-3">{{ pageLabel }}</p>
        </div>
        <PageLinks v-if="store.selectedPage" :page="store.selectedPage" class="mt-1 px-1" />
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
      <SendingRing to="youtube" class="max-md:hidden" :class="ringAt.youtube" />
      <SendingRing to="instagram" class="max-md:hidden" :class="ringAt.instagram" />
      <FloatingPlayer :above-tabs="showTabs" />
    </div>
  </div>
</template>
