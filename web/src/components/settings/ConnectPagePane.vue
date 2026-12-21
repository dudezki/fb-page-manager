<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { api, type Page } from "../../api";
import { num } from "../../format";
import { useAppStore } from "../../stores/app";
import Icon from "../Icon.vue";

/**
 * Connecting a Facebook Page, as three steps: get a token, paste it, then set up each Page it covered.
 * The token goes to the server once and is cleared from the field straight away; it is never kept here.
 */
const store = useAppStore();

const PERMISSIONS = ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "read_insights"];
const EXPLORER = "https://developers.facebook.com/tools/explorer/";

const token = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
const connected = ref<{ page: Page; isNew: boolean }[]>([]);
const checkedAt = ref<number | null>(null);
// The guide is open until the workspace has a Page; after that it's one click away.
const showGuide = ref(store.pages.length === 0);
const field = ref<HTMLInputElement | null>(null);

const done = computed(() => connected.value.length > 0);
const canConnect = computed(() => !busy.value && token.value.trim().length >= 20);

async function connect() {
  if (!canConnect.value) return;
  const known = new Set(store.pages.map((p) => p.id));
  busy.value = true;
  error.value = null;
  try {
    const { pages } = await api.connect(token.value.trim());
    connected.value = pages.map((page) => ({ page, isNew: !known.has(page.id) }));
    checkedAt.value = Date.now();
    showGuide.value = false;
    await store.refresh();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    token.value = ""; // never kept in the browser, whatever happened
    busy.value = false;
  }
}

async function again() {
  connected.value = [];
  checkedAt.value = null;
  error.value = null;
  await nextTick();
  field.value?.focus();
}

const stepState = (n: 1 | 2 | 3) => (n < 3 ? (done.value ? "done" : "active") : done.value ? "active" : "todo");
</script>

<template>
  <div>
    <header>
      <h2 class="text-section font-semibold">Connect a Page</h2>
      <p class="mt-1 max-w-[68ch] text-small text-fg-3">
        Link a Facebook Page so you can upload, caption and publish to it. The token is checked with Facebook, encrypted on the server, and never shown again or
        sent to a browser.
      </p>
    </header>

    <ol class="mt-7 space-y-7">
      <!-- 1 · Get a token -->
      <li>
        <div class="flex items-center gap-3">
          <span class="step" :class="stepState(1)" aria-hidden="true"><Icon v-if="stepState(1) === 'done'" name="check" /><template v-else>1</template></span>
          <h3 class="text-body font-semibold">Get an access token</h3>
          <span v-if="stepState(1) === 'done'" class="sr-only">Done</span>
        </div>
        <div class="mt-3 pl-[38px]">
          <div v-if="showGuide" class="rounded-lg border border-line bg-surface px-4 py-3.5">
            <ol class="space-y-2.5 text-small">
              <li class="flex gap-2.5">
                <span class="font-mono text-fg-3">1.</span>
                <span>
                  Open
                  <a
                    :href="EXPLORER"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="inline-flex items-center gap-1 text-accent underline-offset-2 hover:underline"
                    >Graph API Explorer <Icon name="arrow-up-right" class="size-3.5" /><span class="sr-only">(opens in a new tab)</span></a
                  >
                </span>
              </li>
              <li class="flex gap-2.5"><span class="font-mono text-fg-3">2.</span><span>Pick your Meta app, then choose “Get User Access Token”.</span></li>
              <li class="flex gap-2.5">
                <span class="font-mono text-fg-3">3.</span>
                <div>
                  <span>Tick these four permissions:</span>
                  <ul class="mt-1.5 flex flex-wrap gap-1.5">
                    <li v-for="p in PERMISSIONS" :key="p" class="rounded-sm bg-raised px-2 py-0.5 font-mono text-cap text-fg-2">{{ p }}</li>
                  </ul>
                </div>
              </li>
              <li class="flex gap-2.5"><span class="font-mono text-fg-3">4.</span><span>Generate the token, then copy it.</span></li>
            </ol>
            <p class="mt-3 text-cap text-fg-3">A user token connects every Page you manage at once. Graph API {{ store.me?.app.graphVersion }}.</p>
          </div>
          <button v-else-if="!done" type="button" class="text-small font-medium text-accent hover:underline" @click="showGuide = true">
            Show the steps again
          </button>
        </div>
      </li>

      <!-- 2 · Paste it -->
      <li>
        <div class="flex items-center gap-3">
          <span class="step" :class="stepState(2)" aria-hidden="true"><Icon v-if="stepState(2) === 'done'" name="check" /><template v-else>2</template></span>
          <h3 class="text-body font-semibold">Paste it here</h3>
          <span v-if="stepState(2) === 'done'" class="sr-only">Done</span>
        </div>
        <div class="mt-3 pl-[38px]">
          <p v-if="done" class="text-small text-fg-2">
            Checked with Facebook just now · {{ connected.length }} {{ connected.length === 1 ? "Page" : "Pages" }} found
          </p>
          <template v-else>
            <form class="flex flex-wrap gap-2" @submit.prevent="connect">
              <label class="sr-only" for="fb-token">Facebook access token</label>
              <input
                id="fb-token"
                ref="field"
                v-model="token"
                type="password"
                autocomplete="off"
                spellcheck="false"
                placeholder="Paste token"
                class="field min-w-[240px] flex-1 font-mono"
                :class="error && 'border-bad'"
                :aria-invalid="!!error || undefined"
                :aria-describedby="error ? 'fb-token-error' : undefined"
                :readonly="busy"
                @input="error = null"
              />
              <button class="btn btn-primary h-[38px]" :disabled="!canConnect"><Icon name="link" /> {{ busy ? "Checking with Facebook…" : "Connect" }}</button>
            </form>
            <div v-if="error" id="fb-token-error" role="alert" class="mt-2.5 rounded-md bg-bad-soft px-3.5 py-2.5">
              <p class="text-small font-medium text-bad">{{ error }}</p>
              <p class="mt-0.5 text-cap text-fg-2">Check the four permissions in step 1, generate a new token and paste it again. Nothing was saved.</p>
            </div>
          </template>
        </div>
      </li>

      <!-- 3 · Set up each Page -->
      <li>
        <div class="flex items-center gap-3">
          <span class="step" :class="stepState(3)" aria-hidden="true">3</span>
          <h3 class="text-body font-semibold" :class="!done && 'text-fg-3'">Set up each Page</h3>
        </div>
        <div class="mt-3 pl-[38px]">
          <p v-if="!done" class="text-small text-fg-3">Your Pages appear here once connected.</p>
          <template v-else>
            <ul class="space-y-2" aria-live="polite">
              <li
                v-for="{ page, isNew } in connected"
                :key="page.id"
                class="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-3.5 py-3 ai-reveal"
              >
                <img v-if="page.pictureUrl" :src="page.pictureUrl" alt="" class="size-9 rounded-full object-cover" />
                <span v-else class="grid size-9 place-items-center rounded-full bg-raised text-cap text-fg-2" aria-hidden="true">{{
                  page.name.slice(0, 1).toUpperCase()
                }}</span>
                <div class="min-w-0 flex-1">
                  <p class="flex min-w-0 items-center gap-2">
                    <span class="truncate text-small font-medium">{{ page.name }}</span>
                    <span class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium" :class="isNew ? 'bg-ok-soft text-ok' : 'bg-raised text-fg-2'">{{
                      isNew ? "New" : "Token refreshed"
                    }}</span>
                  </p>
                  <p class="text-cap text-fg-3">
                    <template v-if="page.followers !== null">{{ num(page.followers) }} followers</template
                    ><template v-if="page.followers !== null && !page.lastSyncedAt"> · </template><template v-if="!page.lastSyncedAt">stats syncing…</template>
                  </p>
                </div>
                <RouterLink :to="{ name: 'settings-page', params: { pageId: page.id } }" class="btn btn-secondary"
                  ><Icon name="chevron-right" /> Set up persona</RouterLink
                >
              </li>
            </ul>
            <button type="button" class="mt-3 text-small font-medium text-accent hover:underline" @click="again">Connect another token</button>
          </template>
        </div>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.step {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: 999px;
  border: 1px solid var(--color-line-strong);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-fg-3);
}
.step.active {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.step.done {
  border-color: transparent;
  background: var(--color-ok-soft);
  color: var(--color-ok);
}
.step :deep(svg) {
  width: 14px;
  height: 14px;
}
</style>
