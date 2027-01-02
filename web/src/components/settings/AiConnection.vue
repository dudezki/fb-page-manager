<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { aiIntegrationsApi, company, maker, NO_DAILY_CAP, SCOPE_NAMES, withScope, type Connection, type ConnectionPatch, type Overview, type PageTest, type Scope } from "../../lib/aiIntegrations";
import ConfirmDialog from "../automation/ConfirmDialog.vue";
import Icon from "../Icon.vue";
import Modal from "../Modal.vue";
import ModelLogo from "../ModelLogo.vue";
import Switch from "../Switch.vue";

/** One connected AI app (Figma 83, B): its Pages, permissions and where posts are approved. Every change saves at once. */
const props = defineProps<{ connection: Connection; overview: Overview }>();
const emit = defineEmits<{ changed: [c: Connection]; revoked: [id: string] }>();
const router = useRouter();

const { clientName, clientId } = props.connection;
const ABOUT: Record<Scope, string> = {
  "pages:read": "Posts, comments, reactions and numbers",
  "pages:publish": "Posts, photos, videos and Reels, now or scheduled",
  "pages:manage": "Edit posts, change thumbnails, reply to and hide comments, change the Page’s picture, cover and details",
  "messages:read": `Private Messenger chats: names, text and times. ${clientName}’s maker, ${company(clientId)}, receives what it reads`,
  "messages:send": "Prepares one reply to someone who wrote in the last 24 hours",
  "pages:delete": "Delete posts from Facebook",
  "youtube:read": `The channel’s videos, comments and numbers. ${company(clientId)} receives what it reads`,
  "youtube:publish": "Send videos to YouTube, now or scheduled",
  "youtube:manage": "Edit videos, change thumbnails, reply to comments, change the channel’s banner and details",
  "youtube:delete": "Delete videos from the channel",
  "instagram:read": `The account’s posts, comments and numbers. ${company(clientId)} receives what it reads`,
  "instagram:publish": "Post Reels and photos to Instagram, and draft captions with AI",
  "instagram:manage": "Reply to and hide comments, turn them on or off, change the defaults for new posts",
  "instagram:delete": "Delete posts from the account",
};
const scopes = (Object.keys(ABOUT) as Scope[]).filter((s) => props.overview.scopes.some((x) => x.id === s));

/** What is on the screen: changes show at once, and go back if the server says no. */
const now = ref({ ...props.connection });
const error = ref<string | null>(null);
let pending = 0;
let queue = Promise.resolve();
watch(
  () => props.connection,
  (c) => {
    if (!pending) now.value = { ...c };
  },
);
/** One after the other, so the last change made is the last one saved. */
function save(patch: ConnectionPatch) {
  now.value = { ...now.value, ...patch };
  error.value = null;
  pending++;
  queue = queue.then(async () => {
    try {
      const saved = { ...props.connection, ...(await aiIntegrationsApi.update(props.connection.id, patch)) };
      pending--;
      if (!pending) now.value = { ...saved };
      emit("changed", saved);
    } catch (e) {
      pending--;
      now.value = { ...props.connection };
      error.value = `Not saved. ${e instanceof Error ? e.message : String(e)}`;
    }
  });
}

/** The app asks by itself. One that can't may still have the card, which works after its test. */
const chatAbout = `${clientName} shows the reply and asks you. Accept sends it. If it can’t ask, you get a link.`;

/** One red button on a card removes a whole list of posts that haven't gone out. Only for an app whose card passed its test. */
const deletesAbout = computed(() =>
  now.value.cardState === "passed" ? `${clientName} lists them on a card, and one red button deletes them all. It can’t be undone.` : `First ask ${clientName} to test Page Manager’s card. Until it passes, you get one link to approve the list here.`,
);

const flip = <T,>(list: T[], x: T, on: boolean) => (on ? [...list.filter((y) => y !== x), x] : list.filter((y) => y !== x));
function setPage(id: string, box: HTMLInputElement) {
  if (!box.checked && now.value.pageIds.filter((p) => props.overview.pages.some((x) => x.id === p)).length === 1) {
    box.checked = true;
    error.value = "It needs at least one Page. To stop it altogether, revoke its access.";
    return;
  }
  save({ pageIds: flip(now.value.pageIds, id, box.checked) });
}

/** Without publishing on YouTube the server puts the cap back, so the screen does too. */
function setScope(s: Scope, on: boolean) {
  const scopes = withScope(now.value.scopes, s, on);
  save({ scopes, ...(now.value.noDailyCap && !scopes.includes("youtube:publish") ? { noDailyCap: false } : {}) });
}

const open = ref<Scope | null>(null);
const toolsOf = (s: Scope) => props.overview.tools.filter((t) => t.scope === s || t.or?.includes(s));
function count(s: Scope) {
  const all = toolsOf(s);
  const on = all.filter((t) => !now.value.toolsOff.includes(t.name)).length;
  return `${on < all.length ? `${on} of ` : ""}${all.length} ${all.length === 1 ? "tool" : "tools"}`;
}

const connected = computed(() => {
  const at = props.connection.connectedAt;
  return `Connected ${at ? new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : ""} by ${props.connection.mine ? "you" : props.connection.by}`;
});

// ---- Test ----
const testing = ref(false);
const tested = ref<PageTest[] | null>(null);
async function test() {
  testing.value = true;
  error.value = null;
  try {
    tested.value = (await aiIntegrationsApi.test(props.connection.id)).pages;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    testing.value = false;
  }
}
function checks(t: PageTest): { ok: boolean; text: string }[] {
  if (t.token.status !== "working") return [{ ok: false, text: t.token.detail ?? "Facebook didn't answer" }];
  const until = t.token.expires_at;
  const token = { ok: true, text: `Facebook token works${until === "never" ? ", no end date" : until && until !== "unknown" ? ` until ${until}` : ""}` };
  if (!t.permissions?.known) return [token, ...(t.permissions?.detail ? [{ ok: false, text: t.permissions.detail }] : [])];
  return [token, ...t.permissions.permissions!.map((p) => ({ ok: p.granted, text: p.granted ? p.needed_for : `${p.needed_for}: missing` }))];
}

// ---- Revoke ----
const asking = ref(false);
const revoking = ref(false);
const revokeError = ref<string | null>(null);
const waiting = computed(() => props.overview.waiting.filter((a) => a.connectionId === props.connection.id && a.status === "waiting").length);
async function revoke() {
  revoking.value = true;
  revokeError.value = null;
  try {
    await aiIntegrationsApi.revoke(props.connection.id);
    asking.value = false;
    emit("revoked", props.connection.id);
    void router.replace({ name: "ai-integrations" });
  } catch (e) {
    revokeError.value = e instanceof Error ? e.message : String(e);
  } finally {
    revoking.value = false;
  }
}

const row = "flex items-center gap-4 border-b border-line px-4 py-2.5 lg:px-6";
const head = "border-b border-line px-4 py-3.5 text-section font-semibold lg:px-6";
const box = "size-[18px] shrink-0 accent-[var(--color-accent)]";
</script>

<template>
  <div class="border-t border-line">
    <header class="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-line px-4 py-4 lg:px-6">
      <RouterLink :to="{ name: 'ai-integrations' }" class="-mx-1.5 grid size-8 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg" aria-label="All AI integrations"><Icon name="chevron-left" :size="18" /></RouterLink>
      <ModelLogo :provider="maker(connection.clientId)" />
      <div class="min-w-0 flex-1 basis-[180px]">
        <h2 class="truncate text-body font-medium">{{ connection.clientName }}</h2>
        <!-- A problem takes the place of this line, so nothing below it moves. -->
        <p v-if="error" role="alert" class="result-bad mt-0.5 text-small">{{ error }}</p>
        <p v-else class="mt-0.5 text-small text-fg-3">{{ connected }}</p>
      </div>
      <div class="flex flex-wrap gap-3">
        <button type="button" class="btn btn-secondary" :disabled="testing" :aria-busy="testing" @click="test">{{ testing ? "Testing…" : "Test connection" }}</button>
        <button type="button" class="btn bg-bad-soft text-bad hover:brightness-125" @click="((asking = true), (revokeError = null))">Revoke access</button>
      </div>
    </header>

    <fieldset class="min-w-0">
      <legend class="sr-only">Pages it can use</legend>
      <h3 :class="head" aria-hidden="true">Pages it can use</h3>
      <label v-for="p in overview.pages" :key="p.id" :class="row" class="cursor-pointer hover:bg-raised/40">
        <input type="checkbox" :class="box" :checked="now.pageIds.includes(p.id)" @change="setPage(p.id, $event.target as HTMLInputElement)" />
        <span class="min-w-0 truncate text-body">{{ p.name }}</span>
      </label>
    </fieldset>

    <section aria-label="Permissions">
      <h3 :class="head">Permissions</h3>
      <div v-for="s in scopes" :key="s" class="border-b border-line">
        <div class="flex items-center gap-4 px-4 lg:px-6">
          <button type="button" class="flex min-w-0 flex-1 items-center gap-4 rounded-sm py-2.5 text-left" :aria-expanded="open === s" @click="open = open === s ? null : s">
            <span class="min-w-0 flex-1">
              <span class="block text-body font-medium">{{ SCOPE_NAMES[s] }}</span>
              <span class="mt-0.5 block text-small text-fg-3">{{ ABOUT[s] }}</span>
            </span>
            <span class="tnum shrink-0 text-small text-fg-3">{{ count(s) }}</span>
            <Icon name="chevron-right" class="text-fg-2 transition-transform duration-200 motion-reduce:transition-none" :class="{ 'rotate-90': open === s }" />
          </button>
          <span v-if="s === 'pages:read'" class="text-small text-fg-3">Always</span>
          <Switch v-else :on="now.scopes.includes(s)" :label="SCOPE_NAMES[s]" @change="setScope(s, $event)" />
        </div>
        <ul v-if="open === s" class="fade-in border-t border-line py-1">
          <li v-for="t in toolsOf(s)" :key="t.name" class="flex min-h-9 items-center gap-4 py-1 pr-10 pl-8 lg:pr-12 lg:pl-12">
            <span class="min-w-0 flex-1 text-body text-fg-2"
              >{{ t.title }}<span v-if="t.limit" class="ml-4 text-small text-fg-3">{{ (now.noDailyCap && t.uncapped) || t.limit }}</span></span
            >
            <Switch
              :on="now.scopes.includes(s) && !now.toolsOff.includes(t.name)"
              :label="t.title"
              :disabled="!now.scopes.includes(s)"
              @change="save({ toolsOff: flip(now.toolsOff, t.name, !$event) })"
            />
          </li>
        </ul>
        <div v-if="s === 'youtube:publish'" class="flex items-center gap-4 border-t border-line py-2.5 pr-4 pl-8 lg:pr-6 lg:pl-12">
          <span class="min-w-0 flex-1">
            <span class="block text-body">{{ NO_DAILY_CAP.title }}</span>
            <span class="mt-0.5 block text-small text-fg-3">{{ NO_DAILY_CAP.about }}</span>
          </span>
          <Switch :on="now.noDailyCap" :label="NO_DAILY_CAP.title" :disabled="!now.scopes.includes(s)" @change="save({ noDailyCap: $event })" />
        </div>
      </div>
    </section>

    <fieldset class="min-w-0">
      <legend class="sr-only">Where you approve posts</legend>
      <h3 :class="head" aria-hidden="true">Where you approve posts</h3>
      <label
        v-for="o in [
          { value: 'chat' as const, title: 'In the chat', about: 'The app shows you the post and asks. Your yes there publishes it.' },
          { value: 'app' as const, title: 'Only in Page Manager', about: 'The app prepares it. Nothing goes out until you press the button here.' },
        ]"
        :key="o.value"
        :class="row"
        class="cursor-pointer hover:bg-raised/40"
      >
        <input type="radio" name="approve-in" :class="box" :value="o.value" :checked="now.approveIn === o.value" @change="save({ approveIn: o.value })" />
        <span class="min-w-0">
          <span class="block text-body font-medium">{{ o.title }}</span>
          <span class="mt-0.5 block text-small text-fg-3">{{ o.about }}</span>
        </span>
      </label>
    </fieldset>
    <fieldset v-if="now.scopes.includes('messages:send')" class="min-w-0">
      <legend class="sr-only">Where you send replies</legend>
      <h3 :class="head" aria-hidden="true">Where you send replies</h3>
      <label
        v-for="o in [
          { value: 'app' as const, title: 'Only in Page Manager', about: 'The app gives you a link to the reply.' },
          { value: 'card' as const, title: 'In the chat too', about: chatAbout },
        ]"
        :key="o.value"
        :class="[row, 'cursor-pointer hover:bg-raised/40']"
      >
        <input type="radio" name="replies-in" :class="box" :value="o.value" :checked="now.repliesIn === o.value" @change="save({ repliesIn: o.value })" />
        <span class="min-w-0">
          <span class="block text-body font-medium">{{ o.title }}</span>
          <span class="mt-0.5 block text-small text-fg-3">{{ o.about }}</span>
        </span>
      </label>
    </fieldset>
    <div v-if="now.scopes.includes('pages:delete')" class="flex items-center gap-4 border-b border-line px-4 py-3 lg:px-6">
      <span class="min-w-0 flex-1">
        <span class="block text-body font-medium">Delete scheduled posts from the chat</span>
        <span class="mt-0.5 block text-small text-fg-3">{{ deletesAbout }}</span>
      </span>
      <Switch :on="now.deletesIn === 'card'" label="Delete scheduled posts from the chat" :disabled="now.cardState !== 'passed' && now.deletesIn !== 'card'" @change="save({ deletesIn: $event ? 'card' : 'app' })" />
    </div>
    <p class="border-b border-line px-4 py-3 text-small text-fg-3 lg:px-6">A post that is already up is always deleted here, never in the chat.</p>

    <ConfirmDialog
      :open="asking"
      :title="`Revoke ${connection.clientName}’s access?`"
      :text="`It stops at once.${waiting ? ` ${waiting} ${waiting === 1 ? 'request waiting for your yes is' : 'requests waiting for your yes are'} dropped.` : ''} What is already posted stays.`"
      :action="`Revoke ${connection.clientName}`"
      danger
      :busy="revoking"
      :error="revokeError"
      @close="asking = false"
      @confirm="revoke"
    />
    <Modal v-slot="{ titleId }" :open="!!tested" title="Test connection" width="440px" @close="tested = null">
      <div class="min-h-0 overflow-y-auto p-5">
        <h2 :id="titleId" class="sr-only">Test connection</h2>
        <section v-for="(t, i) in tested ?? []" :key="t.id" :class="{ 'mt-5 border-t border-line pt-5': i }">
          <h3 class="text-section font-semibold">{{ t.name }}</h3>
          <ul class="mt-2.5 space-y-2.5">
            <li v-for="c in checks(t)" :key="c.text" class="flex gap-2 text-small" :class="c.ok ? 'text-fg-2' : 'text-fg'">
              <Icon :name="c.ok ? 'check' : 'alert'" :size="15" class="mt-0.5" :class="c.ok ? 'text-ok' : 'text-warn'" />{{ c.text }}
            </li>
          </ul>
        </section>
        <div class="mt-5 flex justify-end"><button type="button" data-autofocus class="btn btn-secondary" @click="tested = null">Close</button></div>
      </div>
    </Modal>
  </div>
</template>
