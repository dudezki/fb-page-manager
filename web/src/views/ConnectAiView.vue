<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { ApiError } from "../api";
import ModelLogo from "../components/ModelLogo.vue";
import SkeletonRegion from "../components/SkeletonRegion.vue";
import BoneLine from "../components/skeletons/BoneLine.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { aiIntegrationsApi, company, maker, NO_DAILY_CAP, SCOPE_NAMES, withScope, type ApproveIn, type ConnectInfo, type ConnectRequest, type Scope } from "../lib/aiIntegrations";
import { useAppStore } from "../stores/app";

/**
 * Where an AI app sends the person to say yes (Figma 83, C and D). The app's request is checked by the server before
 * anything is shown, and again with the answer; only the server decides where the browser goes next.
 */
const store = useAppStore();
const route = useRoute();

const FIELDS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "resource", "scope", "state"];
const request: ConnectRequest = Object.fromEntries(FIELDS.flatMap((k) => (typeof route.query[k] === "string" ? [[k, route.query[k] as string]] : [])));

const info = ref<ConnectInfo | null>(null);
/** `known`: the server said no, so trying again won't help. */
const problem = ref<{ known: boolean; text: string } | null>(null);
const loading = ref(false);
const skeleton = useSkeleton(loading);
const chosen = reactive({ pageIds: [] as string[], scopes: [] as Scope[], approveIn: "chat" as ApproveIn, noDailyCap: false });
const ABOUT = computed<Record<Scope, string>>(() => ({
  "pages:read": "See posts, comments, reactions and numbers",
  "pages:publish": "Post and schedule, after you say yes",
  "pages:manage": "Edit posts, reply to and hide comments, change the Page’s picture, cover and details",
  "messages:read": `Private Messenger chats, which ${company(info.value?.app.host ?? "")} then receives`,
  "messages:send": "One reply at a time, sent by you in Page Manager",
  "pages:delete": "Delete posts, approved in Page Manager",
  "youtube:read": `The channel’s videos, comments and numbers, which ${company(info.value?.app.host ?? "")} then receives`,
  "youtube:publish": "Send videos to YouTube, after you say yes",
  "youtube:manage": "Edit videos, change thumbnails, reply to comments, change the channel’s banner and details",
  "youtube:delete": "Delete videos, approved in Page Manager",
  "instagram:read": `The account’s posts, comments and numbers, which ${company(info.value?.app.host ?? "")} then receives`,
  "instagram:publish": "Post Reels and photos to Instagram, after you say yes, and draft captions with AI",
  "instagram:manage": "Reply to and hide comments, turn them on or off, change the defaults for new posts",
  "instagram:delete": "Delete posts, approved in Page Manager",
}));
/** Never ticked for the person, even when the app asks. */
const OWN_CHOICE: Scope[] = ["messages:read", "messages:send", "pages:delete", "youtube:read", "youtube:publish", "youtube:manage", "youtube:delete", "instagram:read", "instagram:publish", "instagram:manage", "instagram:delete"];
const options = computed(() => info.value?.scopes.filter((s) => s.id !== "pages:read") ?? []);

const allPages = computed(() => !!info.value && chosen.pageIds.length === info.value.pages.length);
function setAllPages(on: boolean) {
  chosen.pageIds = on ? info.value!.pages.map((p) => p.id) : [];
  noPage.value = false;
}
const canLiftCap = computed(() => options.value.some((s) => s.id === "youtube:publish"));
/** The cap belongs to publishing on YouTube, so the two move together. */
function setScope(s: Scope, on: boolean) {
  chosen.scopes = withScope(chosen.scopes, s, on);
  if (!chosen.scopes.includes("youtube:publish")) chosen.noDailyCap = false;
}
function setNoDailyCap(on: boolean) {
  if (on) setScope("youtube:publish", true);
  chosen.noDailyCap = on;
}
const ticked = computed(() => options.value.filter((s) => chosen.scopes.includes(s.id)).length + Number(chosen.noDailyCap));
const allScopes = computed(() => ticked.value === options.value.length + Number(canLiftCap.value));
function setAllScopes(on: boolean) {
  chosen.scopes = on ? options.value.map((s) => s.id) : [];
  chosen.noDailyCap = on && canLiftCap.value;
}

async function load() {
  if (!store.isOwner) return;
  loading.value = true;
  problem.value = null;
  try {
    const i = await aiIntegrationsApi.connectInfo(request);
    chosen.scopes = i.scopes.filter((s) => s.asked && !OWN_CHOICE.includes(s.id)).map((s) => s.id);
    // With more Pages the person picks, so none is shared by accident.
    chosen.pageIds = i.pages.length === 1 ? [i.pages[0]!.id] : [];
    info.value = i;
  } catch (e) {
    problem.value = { known: e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429, text: e instanceof Error ? e.message : String(e) };
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const busy = ref<"yes" | "no" | null>(null);
const error = ref<string | null>(null);
const noPage = ref(false);
const pagesBox = ref<HTMLElement | null>(null);
async function answer(yes: boolean) {
  if (busy.value) return;
  error.value = null;
  if (yes && !chosen.pageIds.length) {
    noPage.value = true;
    pagesBox.value?.querySelector("input")?.focus();
    return;
  }
  busy.value = yes ? "yes" : "no";
  try {
    const { redirectTo } = yes ? await aiIntegrationsApi.connect({ request, ...chosen }) : await aiIntegrationsApi.deny(request);
    window.location.assign(redirectTo); // stays busy until the browser has left
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    busy.value = null;
  }
}

const line = "flex min-h-[37px] items-center gap-3 border-b border-line py-[9px] max-md:min-h-[45px] max-md:py-[13px]";
const box = "size-[18px] shrink-0 accent-[var(--color-accent)]";
const label = "block w-full border-b border-line py-2 text-body font-semibold";
</script>

<template>
  <main class="mx-auto w-full max-w-[600px] px-5 pt-6 pb-10 md:px-11 md:pt-[72px]">
    <template v-if="!store.isOwner">
      <h1 class="text-page font-semibold text-balance">Only the super admin can connect AI apps</h1>
      <p class="mt-2.5 text-body text-fg-2">Ask them to connect it.</p>
      <RouterLink to="/" class="btn btn-secondary mt-5">Go to Page Manager</RouterLink>
    </template>

    <div v-else-if="problem" role="alert">
      <h1 class="text-page font-semibold text-balance">{{ problem.known ? "This app can’t be connected" : "Couldn’t check this app" }}</h1>
      <p class="mt-2.5 text-body wrap-anywhere text-fg-2">{{ problem.text }}{{ problem.known ? " Nothing was shared." : "" }}</p>
      <RouterLink v-if="problem.known" to="/" class="btn btn-secondary mt-5">Go to Page Manager</RouterLink>
      <button v-else type="button" class="btn btn-secondary mt-5" @click="load">Try again</button>
    </div>

    <SkeletonRegion v-else-if="skeleton" label="Checking the app…">
      <span class="bone mb-5 h-[44px] w-32 rounded-md" />
      <BoneLine :line="32" class="w-96 max-w-full" />
      <BoneLine :line="20" class="mt-2.5 w-80 max-w-full" />
      <div v-for="(rows, i) in [3, 4, 2]" :key="i" class="mt-[18px]">
        <div class="border-b border-line py-2"><BoneLine :line="20" class="w-32" /></div>
        <div v-for="r in rows" :key="r" class="border-b border-line" :class="i === 1 ? 'py-[18px]' : 'py-[8px]'"><BoneLine :line="20" class="w-40" /></div>
      </div>
      <span class="bone mt-[18px] h-[46px] w-36 rounded-md" />
    </SkeletonRegion>

    <form v-else-if="info" class="fade-in" @submit.prevent="answer(true)">
      <div class="mb-5 flex items-center gap-3" aria-hidden="true">
        <ModelLogo :provider="maker(info.app.host)" :size="44" />
        <span class="flex gap-1"><span v-for="i in 3" :key="i" class="size-1 rounded-full bg-fg-3" /></span>
        <img src="/favicon.svg" alt="" class="size-[44px]" />
      </div>
      <h1 class="text-[24px] leading-8 font-semibold text-balance">{{ info.app.name }} wants to use your Pages</h1>
      <p class="mt-2.5 text-body text-fg-2">From {{ info.app.host }}. Signed in as you, the super admin.</p>

      <template v-if="info.pages.length">
        <fieldset ref="pagesBox" class="mt-[18px] min-w-0" :aria-describedby="noPage ? 'no-page' : undefined">
          <legend :class="label">Which Pages?<span v-if="noPage" id="no-page" role="alert" class="ml-3 text-small font-medium text-bad">Choose at least one.</span></legend>
          <label v-if="info.pages.length > 1" :class="line" class="cursor-pointer">
            <input type="checkbox" :checked="allPages" :indeterminate="!allPages && chosen.pageIds.length > 0" :class="box" @change="setAllPages(($event.target as HTMLInputElement).checked)" />
            <span class="text-body font-medium">All Pages</span>
          </label>
          <label v-for="p in info.pages" :key="p.id" :class="line" class="cursor-pointer">
            <input v-model="chosen.pageIds" type="checkbox" :value="p.id" :class="box" @change="noPage = false" />
            <span class="min-w-0 text-body wrap-anywhere">{{ p.name }}</span>
          </label>
        </fieldset>

        <fieldset class="mt-[18px] min-w-0">
          <legend :class="label">What may it do?</legend>
          <label :class="line" class="cursor-pointer">
            <input type="checkbox" :checked="allScopes" :indeterminate="!allScopes && ticked > 0" :class="box" @change="setAllScopes(($event.target as HTMLInputElement).checked)" />
            <span class="text-body font-medium">Everything</span>
          </label>
          <div :class="line">
            <span class="min-w-0 flex-1"
              ><span class="block text-body">{{ SCOPE_NAMES["pages:read"] }}</span><span class="mt-0.5 block text-small text-fg-3">{{ ABOUT["pages:read"] }}</span></span
            >
            <span class="text-small text-fg-3">Always</span>
          </div>
          <template v-for="s in options" :key="s.id">
            <label :class="line" class="cursor-pointer">
              <input type="checkbox" :checked="chosen.scopes.includes(s.id)" :class="box" @change="setScope(s.id, ($event.target as HTMLInputElement).checked)" />
              <span class="min-w-0"
                ><span class="block text-body">{{ SCOPE_NAMES[s.id] }}</span><span class="mt-0.5 block text-small text-fg-3">{{ ABOUT[s.id] }}</span></span
              >
            </label>
            <label v-if="s.id === 'youtube:publish'" :class="line" class="cursor-pointer pl-[30px]">
              <input type="checkbox" :checked="chosen.noDailyCap" :class="box" @change="setNoDailyCap(($event.target as HTMLInputElement).checked)" />
              <span class="min-w-0"
                ><span class="block text-body">{{ NO_DAILY_CAP.title }}</span><span class="mt-0.5 block text-small text-fg-3">{{ NO_DAILY_CAP.about }}</span></span
              >
            </label>
          </template>
        </fieldset>

        <fieldset class="mt-[18px] min-w-0">
          <legend :class="label">Where do you approve posts?</legend>
          <label :class="line" class="cursor-pointer"><input v-model="chosen.approveIn" type="radio" name="approve" value="chat" :class="box" /><span class="text-body">In the chat</span></label>
          <label :class="line" class="cursor-pointer"><input v-model="chosen.approveIn" type="radio" name="approve" value="app" :class="box" /><span class="text-body">Only in Page Manager</span></label>
        </fieldset>

        <div class="mt-[18px] flex gap-2.5 max-md:flex-col">
          <button class="btn btn-primary h-[46px] px-5" :disabled="!!busy">{{ busy === "yes" ? "Connecting…" : `Connect ${info.app.name}` }}</button>
          <button type="button" class="btn btn-ghost h-[46px] px-5" :disabled="!!busy" @click="answer(false)">Cancel</button>
        </div>
        <p v-if="error" role="alert" class="result-bad mt-[18px] text-small">{{ error }}</p>
        <p v-else class="mt-[18px] text-small text-fg-3">You can change this or take it back at any time in Settings › AI integrations.</p>
      </template>
      <template v-else>
        <p class="mt-[18px] text-body text-fg-2">Connect a Facebook Page first, then come back from {{ info.app.name }}.</p>
        <RouterLink :to="{ name: 'settings-connect' }" class="btn btn-primary mt-5">Connect a Page</RouterLink>
      </template>
    </form>
  </main>
</template>
