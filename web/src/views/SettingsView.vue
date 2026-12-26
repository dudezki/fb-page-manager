<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import Icon from "../components/Icon.vue";
import AiIntegrationsPane from "../components/settings/AiIntegrationsPane.vue";
import ArtworkModelsPane from "../components/settings/ArtworkModelsPane.vue";
import ConnectPagePane from "../components/settings/ConnectPagePane.vue";
import PageSettingsPane from "../components/settings/PageSettingsPane.vue";
import PeoplePane from "../components/settings/PeoplePane.vue";
import SpendPane from "../components/settings/SpendPane.vue";
import WardrobePane from "../components/settings/WardrobePane.vue";
import WorkspaceSettingsPane from "../components/settings/WorkspaceSettingsPane.vue";
import { useAppStore } from "../stores/app";

// /settings shows the workspace defaults; /settings/connect connects a Page; /settings/artwork-models the artwork picker's models;
// /settings/wardrobe the outfits and clothing pieces; /settings/people who can sign in; /settings/ai-spend the AI spend
// and its budget; /settings/ai-integrations the connected AI apps, with /:id one of them; /settings/pages/:pageId one Page.
const props = defineProps<{ pageId?: string; id?: string }>();
const route = useRoute();
const artwork = computed(() => route.name === "settings-artwork");
const wardrobe = computed(() => route.name === "settings-wardrobe");
const connecting = computed(() => route.name === "settings-connect");
const people = computed(() => route.name === "users");
const spend = computed(() => route.name === "ai-spend");
const integrations = computed(() => route.name === "ai-integrations" || route.name === "ai-integration");
/** Panes made for phones too: the heading and the list step aside for them there. */
const onPhones = computed(() => spend.value || integrations.value);
const defaults = computed(() => route.name === "settings");
const store = useAppStore();
const page = computed(() => (props.pageId ? (store.pages.find((p) => p.id === props.pageId) ?? null) : null));
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
const row = "flex min-h-[34px] items-center gap-2.5 rounded-md px-2 py-1.5 text-small font-medium";
const rowState = (active: boolean) => (active ? "bg-raised text-fg" : "text-fg-2 hover:bg-raised/60 hover:text-fg");
</script>

<template>
  <!-- Phones get AI spend and what AI apps want approved, the settings panes made for them, so the heading and the list step aside. -->
  <header class="mb-7" :class="{ 'max-md:sr-only': onPhones }">
    <h1 class="text-page font-semibold">Settings</h1>
    <p class="mt-1 max-w-[80ch] text-small text-fg-3">
      Each Page keeps its own persona, instruction and rules. Workspace defaults apply wherever a Page has not set its own.
    </p>
  </header>

  <!-- Google sent the person back, but the sign-in there no longer counts (server/src/routes/youtube.ts). -->
  <p v-if="route.query.youtube && !pageId" role="alert" class="notice notice-warn mb-6">
    {{ route.query.youtube === "expired" ? "Connecting YouTube took too long or was started somewhere else." : "YouTube couldn't be connected." }} Open the Page and connect it again.
  </p>

  <div class="gap-10 md:grid md:grid-cols-[220px_minmax(0,1fr)]">
    <nav class="mb-8 space-y-5 md:mb-0" :class="{ 'max-md:hidden': onPhones }" aria-label="Settings">
      <div>
        <h2 class="px-2 pb-1.5 text-cap font-medium text-fg-3">Pages</h2>
        <ul class="space-y-0.5">
          <li v-for="p in store.pages" :key="p.id">
            <RouterLink
              :to="{ name: 'settings-page', params: { pageId: p.id } }"
              :class="[row, rowState(p.id === pageId)]"
              :aria-current="p.id === pageId ? 'page' : undefined"
            >
              <img v-if="p.pictureUrl" :src="p.pictureUrl" alt="" class="size-5 rounded-sm object-cover" />
              <span v-else class="grid size-5 place-items-center rounded-sm bg-raised text-[10px] text-fg-2" aria-hidden="true">{{ initials(p.name) }}</span>
              <span class="min-w-0 flex-1 truncate">{{ p.name }}</span>
              <span class="size-1.5 rounded-full" :class="p.connected ? 'bg-ok' : 'bg-warn'" aria-hidden="true" />
              <span class="sr-only">{{ p.connected ? "Connected" : "No token" }}</span>
            </RouterLink>
          </li>
          <li>
            <RouterLink :to="{ name: 'settings-connect' }" :class="[row, rowState(connecting)]" :aria-current="connecting ? 'page' : undefined"
              ><Icon name="link" class="mx-0.5" /> Connect a Page</RouterLink
            >
          </li>
        </ul>
      </div>
      <div>
        <h2 class="px-2 pb-1.5 text-cap font-medium text-fg-3">Workspace</h2>
        <ul class="space-y-0.5">
          <li>
            <RouterLink
              :to="{ name: 'settings' }"
              :class="[row, rowState(defaults)]"
              :aria-current="defaults ? 'page' : undefined"
              ><Icon name="settings" class="mx-0.5" /> Defaults</RouterLink
            >
          </li>
          <li>
            <RouterLink :to="{ name: 'settings-artwork' }" :class="[row, rowState(artwork)]" :aria-current="artwork ? 'page' : undefined"
              ><Icon name="image" class="mx-0.5" /> Artwork models</RouterLink
            >
          </li>
          <li>
            <RouterLink :to="{ name: 'settings-wardrobe' }" :class="[row, rowState(wardrobe)]" :aria-current="wardrobe ? 'page' : undefined"
              ><Icon name="hanger" class="mx-0.5" /> Wardrobe</RouterLink
            >
          </li>
          <li>
            <RouterLink :to="{ name: 'users' }" :class="[row, rowState(people)]" :aria-current="people ? 'page' : undefined"
              ><Icon name="users" class="mx-0.5" /> People</RouterLink
            >
          </li>
          <li>
            <RouterLink :to="{ name: 'ai-spend' }" :class="[row, rowState(spend)]" :aria-current="spend ? 'page' : undefined"
              ><Icon name="coins" class="mx-0.5" /> AI spend and budget</RouterLink
            >
          </li>
          <li>
            <RouterLink :to="{ name: 'ai-integrations' }" :class="[row, rowState(integrations)]" :aria-current="integrations ? 'page' : undefined"
              ><Icon name="plug" class="mx-0.5" /> AI integrations</RouterLink
            >
          </li>
        </ul>
      </div>
    </nav>

    <div class="min-w-0" :class="{ 'max-w-[868px]': !wardrobe && !spend && !integrations }">
      <PageSettingsPane v-if="page" :key="page.id" :page="page" />
      <div v-else-if="pageId" class="text-small text-fg-2">
        <p v-if="store.pages.length">This Page isn't connected here. Pick a Page from the list.</p>
        <p v-else>Loading Pages…</p>
      </div>
      <ConnectPagePane v-else-if="connecting" />
      <ArtworkModelsPane v-else-if="artwork" />
      <WardrobePane v-else-if="wardrobe" />
      <PeoplePane v-else-if="people" />
      <SpendPane v-else-if="spend" />
      <AiIntegrationsPane v-else-if="integrations" :id="id" />
      <WorkspaceSettingsPane v-else />
    </div>
  </div>
</template>
