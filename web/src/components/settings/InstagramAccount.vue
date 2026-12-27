<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { instagramApi, profileUrl, type InstagramState, type Lookup } from "../../lib/instagramApi";
import { num } from "../../format";
import { useAppStore } from "../../stores/app";
import Icon from "../Icon.vue";
import InstagramIcon from "../InstagramIcon.vue";
import MadeWithAi from "../MadeWithAi.vue";
import Modal from "../Modal.vue";
import Switch from "../Switch.vue";

/**
 * Settings → a Page → Instagram (Figma 95 A): the Instagram account linked to the Page on Facebook. It is read with the
 * Page's own token, so there is no second sign-in. An account is linked here only after the person confirms it.
 * Automatic sync (Figma 101 D) only switches Instagram on beforehand for each new movie; every post has its own yes.
 */
const props = defineProps<{ pageId: string; pageName: string }>();
const store = useAppStore();
const state = ref<InstagramState | null>(null);
/** What Facebook said when last asked. Null until it answers. */
const found = ref<Lookup | null>(null);
/** Permissions that managing posts still needs (Figma 101 B). */
const missing = ref<string[]>([]);
const error = ref<string | null>(null);
const busy = ref<"check" | "connect" | "save" | "disconnect" | null>(null);
const msg = ref<{ ok: boolean; text: string } | null>(null);

const account = computed(() => state.value?.account ?? null);
/** The account Facebook names, waiting for the yes. */
const offered = computed(() => (!account.value && found.value?.outcome === "found" ? found.value.account : null));
/** Nothing to show where the app has no Instagram and this Page never had it. */
const shown = computed(() => (state.value ? state.value.on || !!account.value : !!store.me?.app.instagram));
const NEEDED_FOR: Record<string, string> = { instagram_manage_insights: "see views and reach", instagram_manage_comments: "turn comments on or off", instagram_manage_contents: "delete posts" };
const connectedOn = computed(() => (account.value ? new Date(account.value.connectedAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : ""));
const details = (a: { name: string | null; followers: number | null }) => [a.name, a.followers === null ? null : `${num(a.followers)} ${a.followers === 1 ? "follower" : "followers"}`].filter(Boolean).join(" · ");

async function check(id = props.pageId) {
  busy.value = "check";
  try {
    const { found: f, missing: m, ...rest } = await instagramApi.check(id);
    if (props.pageId !== id) return;
    state.value = rest;
    found.value = f;
    missing.value = m;
  } catch (e) {
    if (props.pageId === id) found.value = { outcome: "failed", message: e instanceof Error ? e.message : String(e) };
  } finally {
    busy.value = null;
  }
}
async function load(id: string) {
  state.value = null;
  found.value = null;
  missing.value = [];
  error.value = null;
  msg.value = null;
  try {
    const r = await instagramApi.get(id);
    if (props.pageId !== id) return;
    state.value = r;
    // Facebook is asked on opening, so the account and today's count are current. Off: nothing is asked.
    if (r.on) await check(id);
  } catch (e) {
    if (props.pageId === id) error.value = e instanceof Error ? e.message : String(e);
  }
}
watch(() => props.pageId, load, { immediate: true });

async function run(kind: "connect" | "save" | "disconnect", work: () => Promise<InstagramState>, done?: string) {
  if (busy.value) return;
  busy.value = kind;
  msg.value = null;
  try {
    state.value = await work();
    if (done) msg.value = { ok: true, text: done };
    // The Page menu shows the account too.
    const listed = store.pages.find((p) => p.id === props.pageId);
    const a = state.value.account;
    if (listed) listed.instagram = a && state.value.on ? { id: a.id, username: a.username, followers: a.followers, needsReconnect: a.needsReconnect, aiGenerated: a.aiGenerated, autoSync: a.autoSync } : null;
  } catch (e) {
    msg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    busy.value = null;
  }
}
const connect = () => run("connect", () => instagramApi.connect(props.pageId, offered.value!.id), "Instagram account connected.");
/** The answer about AI that automatic sync is being agreed to with. */
const proposal = ref<boolean | null>(null);
const save = (s: { aiGenerated: boolean; autoSync: boolean; agreed?: boolean }, done?: string) => run("save", () => instagramApi.save(props.pageId, account.value!.id, s), done);
/** With automatic sync on, another answer changes what they agreed to. */
const answer = (aiGenerated: boolean) => (account.value!.autoSync ? void (proposal.value = aiGenerated) : void save({ aiGenerated, autoSync: false }));
function setAuto(on: boolean) {
  if (on) proposal.value = account.value!.aiGenerated;
  else void save({ aiGenerated: account.value!.aiGenerated!, autoSync: false }, "Automatic sync is off. Movies you already confirmed still go to Instagram; stop one on its own page.");
}
async function agree() {
  await save({ aiGenerated: proposal.value!, autoSync: true, agreed: true }, "Automatic sync is on for new movies.");
  proposal.value = null;
}
async function disconnect() {
  const a = account.value!;
  const n = state.value?.waiting ?? 0;
  const lost = n ? ` ${n === 1 ? "1 post that hasn't gone up yet is" : `${n} posts that haven't gone up yet are`} dropped.` : "";
  if (!confirm(`Disconnect @${a.username} from ${props.pageName}? Its details are deleted from Page Manager now.${lost} Nothing changes on Instagram.`)) return;
  await run("disconnect", () => instagramApi.disconnect(props.pageId), `@${a.username} is disconnected and its stored details deleted.`);
  found.value = null;
  if (state.value?.on) void check();
}
</script>

<template>
  <section v-if="shown || error" class="border-t border-line pt-8" aria-labelledby="instagram">
    <h2 id="instagram" class="flex scroll-mt-4 items-center gap-2 text-section font-semibold"><InstagramIcon :size="16" /> Instagram</h2>
    <p class="mt-1 max-w-[68ch] text-small text-fg-3">The Instagram account linked to this Page on Facebook. It uses the Page's own token.</p>

    <p v-if="error" role="alert" class="mt-4 text-small text-bad">{{ error }} <button type="button" class="ml-1 font-medium text-accent hover:underline" @click="load(pageId)">Try again</button></p>
    <span v-else-if="!state || (!account && state.on && !found)" class="bone mt-4 block h-[96px] max-w-[640px] rounded-md" aria-hidden="true" />

    <div v-if="state && !error && (account || found || !state.on)" class="mt-4 grid max-w-[640px] grid-cols-[minmax(0,1fr)] gap-4">
      <!-- Connected, or must be reconnected -->
      <template v-if="account">
        <div class="flex flex-wrap items-center gap-3">
          <img v-if="account.pictureUrl" :src="account.pictureUrl" alt="" referrerpolicy="no-referrer" class="size-10 rounded-full object-cover" />
          <span v-else class="grid size-10 place-items-center rounded-full bg-raised text-fg-3"><Icon name="user" /></span>
          <div class="min-w-0 flex-1">
            <span class="block truncate text-body font-medium">@{{ account.username }}</span>
            <span v-if="details(account)" class="block truncate text-cap" :class="account.needsReconnect ? 'text-fg-3' : 'text-fg-2'">{{ details(account) }}</span>
          </div>
        </div>
        <div v-if="!state.on" class="notice notice-warn">Instagram is switched off for this workspace, so this account isn't read.</div>
        <p v-else-if="account.needsReconnect" class="text-small text-warn">{{ account.lostReason ?? "Instagram can't be reached for this account." }} <template v-if="state.waiting">{{ state.waiting === 1 ? "1 post waits" : `${state.waiting} posts wait` }} for it. </template>Its stored details are deleted after 29 days.</p>
        <div v-else class="grid gap-1 border-t border-line pt-4 text-cap">
          <p v-if="account.posts" class="tnum text-fg-2">Posts today: {{ num(account.posts.used) }} of {{ num(account.posts.limit) }}</p>
          <p v-else class="text-fg-2">This Page can read the account but not post to it. Posting needs instagram_content_publish.</p>
          <p class="text-fg-3">Connected {{ connectedOn }}<template v-if="account.connectedBy"> by {{ account.connectedBy }}</template></p>
        </div>
        <div v-if="state.on && !account.needsReconnect && missing.length" class="border-t border-line pt-4">
          <p class="text-small font-medium">Managing posts needs {{ missing.length === 1 ? "one more permission" : `${missing.length} more permissions` }}</p>
          <p class="mt-1 max-w-[68ch] text-cap text-fg-2">Grant these to the app on Facebook, then check again:</p>
          <ul class="mt-1 space-y-0.5 text-cap text-fg-2">
            <li v-for="p in missing" :key="p"><code class="font-mono text-fg">{{ p }}</code>: {{ NEEDED_FOR[p] }}</li>
          </ul>
          <button type="button" class="btn btn-secondary mt-3" :disabled="!!busy" @click="check()">{{ busy === "check" ? "Checking…" : "Check again" }}</button>
        </div>
        <template v-if="state.on && !account.needsReconnect && account.posts">
          <div class="border-t border-line pt-4"><MadeWithAi :value="account.aiGenerated" legend="Are your movies made or changed with AI?" :disabled="!!busy" @change="answer" /></div>
          <div class="flex items-center gap-4">
            <div class="min-w-0 flex-1">
              <p class="text-small font-medium">Automatic sync</p>
              <p class="text-cap text-fg-3">{{ account.aiGenerated === null ? "Answer the question above first." : "“Also post to Instagram” starts on for each new movie. You still confirm every post." }}</p>
            </div>
            <Switch :on="account.autoSync" label="Automatic sync" :disabled="!!busy || account.aiGenerated === null" @change="setAuto" />
          </div>
        </template>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2" :class="state.on && !account.needsReconnect && account.posts && 'border-t border-line pt-4'">
          <RouterLink v-if="account.needsReconnect && state.on" :to="{ name: 'settings-connect' }" class="btn btn-secondary">Reconnect the Page</RouterLink>
          <a v-else-if="!account.needsReconnect" :href="profileUrl(account.username)" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">View on Instagram <Icon name="arrow-up-right" :size="14" /></a>
          <button type="button" class="btn btn-ghost text-bad" :disabled="!!busy" @click="disconnect">{{ busy === "disconnect" ? "Disconnecting…" : "Disconnect" }}</button>
        </div>
      </template>

      <!-- Found: nothing is linked until the button is pressed -->
      <template v-else-if="offered">
        <div class="flex items-center gap-3">
          <img v-if="offered.pictureUrl" :src="offered.pictureUrl" alt="" referrerpolicy="no-referrer" class="size-10 rounded-full object-cover" />
          <span v-else class="grid size-10 place-items-center rounded-full bg-raised text-fg-3"><Icon name="user" /></span>
          <div class="min-w-0 flex-1">
            <span class="block truncate text-body font-medium">@{{ offered.username }}</span>
            <span v-if="details(offered)" class="block truncate text-cap text-fg-2">{{ details(offered) }}</span>
          </div>
        </div>
        <p class="max-w-[68ch] text-small text-fg-2">
          Connect @{{ offered.username }} to the Page {{ pageName }}? Page Manager reads this account's name, picture and follower count. It posts nothing there.
          <template v-if="state.policies.terms && state.policies.privacy">
            By connecting, you agree to Page Manager's
            <a :href="state.policies.terms" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">Terms of Service</a> and
            <a :href="state.policies.privacy" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">Privacy Policy</a>.
          </template>
        </p>
        <div>
          <button type="button" class="btn btn-primary" :disabled="!!busy" @click="connect">{{ busy === "connect" ? "Connecting…" : "Connect account" }}</button>
        </div>
      </template>

      <!-- No account, or the token can't see one -->
      <template v-else-if="found?.outcome === 'none'">
        <p class="text-small">This Page has no Instagram account linked.</p>
        <ol class="max-w-[68ch] list-decimal space-y-1 pl-5 text-cap text-fg-2">
          <li>In Instagram, switch the account to Professional (Business or Creator).</li>
          <li>On Facebook, open the Page's settings › Linked accounts and connect Instagram.</li>
          <li>Come back and check again.</li>
        </ol>
        <p class="max-w-[68ch] text-cap text-fg-3">If one is linked already, the app may be missing instagram_basic: grant it on Facebook, then check again.</p>
        <div>
          <button type="button" class="btn btn-secondary" :disabled="!!busy" @click="check()">{{ busy === "check" ? "Checking…" : "Check again" }}</button>
        </div>
      </template>

      <template v-else-if="found?.outcome === 'permission'">
        <div class="notice notice-warn">Page Manager can't read Instagram for this Page. It needs instagram_basic, and instagram_content_publish to post.</div>
        <p class="max-w-[68ch] text-cap text-fg-2">Grant both to the app on Facebook, then check again. If that isn't enough, reconnect the Page with a new token; its posts, settings and YouTube channel stay.</p>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="button" class="btn btn-secondary" :disabled="!!busy" @click="check()">{{ busy === "check" ? "Checking…" : "Check again" }}</button>
          <RouterLink :to="{ name: 'settings-connect' }" class="text-small font-medium text-accent hover:underline">Reconnect the Page</RouterLink>
        </div>
      </template>

      <template v-else-if="found?.outcome === 'token'">
        <p class="text-small text-warn">This Page must be reconnected before Instagram can be read.</p>
        <div><RouterLink :to="{ name: 'settings-connect' }" class="btn btn-secondary">Reconnect the Page</RouterLink></div>
      </template>

      <template v-else-if="found?.outcome === 'failed'">
        <p role="alert" class="text-small text-bad">{{ found.message }}</p>
        <div>
          <button type="button" class="btn btn-secondary" :disabled="!!busy" @click="check()">{{ busy === "check" ? "Checking…" : "Try again" }}</button>
        </div>
      </template>

      <p v-if="msg" role="status" class="text-small" :class="msg.ok ? 'result-ok' : 'result-bad'">{{ msg.text }}</p>
    </div>

    <Modal :open="proposal !== null && !!account" title="Automatic sync" width="500px" :locked="!!busy" @close="proposal = null">
      <template #default="{ titleId }">
        <div v-if="proposal !== null && account" class="overflow-y-auto p-5">
          <h2 :id="titleId" class="text-section font-semibold break-words">Include @{{ account.username }} with every new movie?</h2>
          <ul class="mt-4 list-disc space-y-1.5 pl-5 text-small text-fg-2">
            <li>“Also post to Instagram” starts on for every new movie you post to {{ pageName }}. You can switch it off there.</li>
            <li>The Instagram caption starts as the Facebook one. You can change it before posting.</li>
            <li>Each one starts with Instagram's AI label <strong class="font-medium text-fg">{{ proposal ? "on" : "off" }}</strong>. You can change this too.</li>
            <li>Movies Instagram can't take (over 15 minutes or 300 MB) go to Facebook only.</li>
          </ul>
          <div class="mt-5 flex justify-end gap-2 max-md:flex-col-reverse">
            <button type="button" class="btn btn-ghost" :disabled="!!busy" @click="proposal = null">Cancel</button>
            <button type="button" class="btn btn-primary" :disabled="!!busy" @click="agree">{{ busy ? "Saving…" : account.autoSync ? "Agree to the change" : "Turn on automatic sync" }}</button>
          </div>
        </div>
      </template>
    </Modal>
  </section>
</template>
