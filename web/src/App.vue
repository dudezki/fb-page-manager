<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import { api } from "./api";
import Avatar from "./components/Avatar.vue";
import Icon, { type IconName } from "./components/Icon.vue";
import SkeletonRegion from "./components/SkeletonRegion.vue";
import UploadRing from "./components/UploadRing.vue";
import { useSkeleton } from "./composables/useSkeleton";
import { useAppStore } from "./stores/app";
import { useUploadsStore } from "./stores/uploads";
import { num } from "./format";
import type { Page } from "./api";

const store = useAppStore();
const uploads = useUploadsStore();
const route = useRoute();
const router = useRouter();
const pickerOpen = ref(false);
// A reload waits for the sign-in check before any screen can show: bones instead of a blank page.
const booting = ref(true);
void router.isReady().finally(() => (booting.value = false));
const bootSkeleton = useSkeleton(booting);

const signedIn = computed(() => !route.meta.public && !!store.me);
const nav = computed(() => {
  const items: { to: string; label: string; icon: IconName }[] = [
    { to: "/", label: "Home", icon: "home" },
    { to: "/batches", label: "Uploads", icon: "film" },
  ];
  if (store.isOwner) items.push({ to: "/videos", label: "Videos", icon: "image" }, { to: "/users", label: "People", icon: "users" }, { to: "/settings", label: "Settings", icon: "settings" });
  return items;
});
const isActive = (to: string) => route.path === to || (to !== "/" && route.path.startsWith(to) && route.path !== "/batches/new");
const accountName = computed(() => store.me?.user.name || store.me?.user.email || "");
const pageLabel = computed(() => store.selectedPage?.name ?? (!store.batchesLoaded ? "Loading" : store.isOwner ? "No Page connected" : "No Page assigned"));

let timer: number | undefined;
watch(
  signedIn,
  (on) => {
    window.clearInterval(timer);
    if (!on) return;
    const tick = async () => {
      await store.refresh();
      // Facebook uploads left mid-way (reload, or another tab) carry on from here.
      if (store.isOwner) uploads.resume(store.batches);
    };
    void tick();
    timer = window.setInterval(() => void tick(), 20_000);
  },
  { immediate: true },
);
onUnmounted(() => window.clearInterval(timer));

async function signOut() {
  await api.logout().catch(() => {});
  uploads.reset();
  store.reset();
  await router.push({ name: "login" });
}

/** "12.4K followers"; null when the count is unknown or the Page needs reconnecting. */
function pageMeta(p: Page | null | undefined) {
  if (!p) return null;
  if (!p.connected) return "Reconnect needed";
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
  <SkeletonRegion v-if="booting && bootSkeleton" label="Loading Page Manager…">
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
    <aside class="sticky top-0 flex h-dvh w-[240px] shrink-0 flex-col border-r border-line bg-sidebar px-3 py-4 max-md:hidden">
      <!-- Page switcher -->
      <div ref="pickerRoot" class="relative mb-4">
        <button
          ref="pickerButton"
          class="flex w-full items-center gap-2.5 rounded-md border px-2 py-2 text-left transition-colors"
          :class="pickerOpen ? 'border-line-strong bg-hover' : 'border-line bg-surface hover:bg-hover'"
          :aria-expanded="pickerOpen"
          aria-haspopup="menu"
          :aria-label="`Page: ${pageLabel}. Switch Page`"
          @click="pickerOpen ? closePicker() : openPicker()"
          @keydown.down.prevent="openPicker()"
        >
          <Avatar v-if="store.selectedPage" :name="store.selectedPage.name" :src="store.selectedPage.pictureUrl" :size="36" />
          <span v-else-if="!store.batchesLoaded" class="bone size-9 shrink-0 rounded-full" aria-hidden="true" />
          <span v-else class="grid size-9 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="play" :size="14" /></span>
          <span class="min-w-0 flex-1">
            <span v-if="!store.selectedPage && !store.batchesLoaded" class="bone h-3 w-28" aria-hidden="true" />
            <span v-else class="block truncate text-small font-medium text-fg">{{ pageLabel }}</span>
            <span
              v-if="pageMeta(store.selectedPage)"
              class="tnum block truncate text-cap"
              :class="store.selectedPage?.connected ? 'text-fg-3' : 'text-warn'"
              >{{ pageMeta(store.selectedPage) }}</span
            >
          </span>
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
            class="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-offset-[-2px] hover:bg-hover focus-visible:bg-hover"
            :class="{ 'bg-hover': p.id === store.selectedPage?.id }"
            @click="choose(p.id)"
          >
            <Avatar :name="p.name" :src="p.pictureUrl" :size="32" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-small font-medium text-fg">{{ p.name }}</span>
              <span v-if="pageMeta(p)" class="tnum block truncate text-cap" :class="p.connected ? 'text-fg-3' : 'text-warn'">{{ pageMeta(p) }}</span>
            </span>
            <Icon v-if="p.id === store.selectedPage?.id" name="check" class="text-accent" />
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

      <RouterLink to="/batches/new" class="btn btn-primary mb-4 w-full justify-center"><Icon name="upload" /> Upload a movie</RouterLink>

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
            v-if="store.isOwner && item.to === '/batches' && store.newBatches.length"
            class="tnum rounded-full bg-accent-soft px-1.5 text-cap font-medium text-accent"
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

    <!-- Narrow screens: top bar -->
    <div class="flex min-w-0 flex-1 flex-col">
      <nav aria-label="Main" class="flex gap-1 border-b border-line bg-sidebar px-3 py-2 md:hidden">
        <RouterLink v-for="item in nav" :key="item.to" :to="item.to" class="flex h-9 items-center gap-2 rounded-md px-2.5 text-small text-fg-2 hover:bg-hover">
          <Icon :name="item.icon" />{{ item.label }}
        </RouterLink>
        <RouterLink to="/batches/new" class="ml-auto flex h-9 items-center gap-2 rounded-md px-2.5 text-small text-accent hover:bg-hover"><Icon name="upload" />Upload</RouterLink>
      </nav>
      <div v-if="store.loadError" role="alert" class="mx-6 mt-4 flex items-center gap-2 rounded-md bg-bad-soft px-3 py-2 text-small text-bad">
        <Icon name="alert" /> {{ store.loadError }}
      </div>
      <!-- While the upload ring shows, keep page headers clear of it. -->
      <main class="mx-auto w-full max-w-[1240px] px-6 py-6 lg:px-8" :class="{ '!pr-20': uploads.jobs.length }">
        <RouterView />
      </main>
      <UploadRing />
    </div>
  </div>
</template>
