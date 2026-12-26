<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { channelUrl, visibilityName, youtubeApi, type TwinState, type YouTubeChoices } from "../../lib/youtubeApi";
import { useAppStore } from "../../stores/app";
import Icon from "../Icon.vue";
import Modal from "../Modal.vue";
import Switch from "../Switch.vue";
import YouTubeChoicesFields from "../YouTubeChoicesFields.vue";

/**
 * Settings → a Page → YouTube: the channel its new videos can also go to. A channel is linked only after the person
 * confirms it here. Automatic sync only switches YouTube on beforehand for each new video; every upload has its own yes.
 */
const props = defineProps<{ pageId: string; pageName: string }>();
const store = useAppStore();
const route = useRoute();
const router = useRouter();
const state = ref<TwinState | null>(null);
const error = ref<string | null>(null);
const busy = ref<"connect" | "confirm" | "save" | "disconnect" | null>(null);
const msg = ref<{ ok: boolean; text: string } | null>(null);
const noChannel = ref(false);
/** The automatic sync being agreed to. */
const proposal = ref<YouTubeChoices | null>(null);

const twin = computed(() => state.value?.channel ?? null);
const pending = computed(() => state.value?.pending ?? null);
/** Nothing to show when the app has no YouTube and this Page never had it. */
const shown = computed(() => (state.value ? state.value.on || !!twin.value : !!store.me?.app.youtube));
/** What connecting again would add, in the person's words. */
const more = computed(() => {
  const t = twin.value;
  if (!t || !t.canGiveMore || t.needsReconnect || !state.value?.on) return null;
  const parts = [...(t.access.manage ? [] : ["edit and delete videos", "answer comments"]), ...(t.access.analytics ? [] : ["see the channel's analytics"])];
  return new Intl.ListFormat("en", { type: "conjunction" }).format(parts);
});
/** What the channel waiting to be confirmed would let the app do, beyond uploading. */
const pendingExtras = computed(() => {
  const a = pending.value?.access;
  if (!a) return "";
  const parts = [...(a.manage ? ["change or delete its videos", "read and answer its comments"] : []), ...(a.analytics ? ["read its analytics"] : [])];
  return parts.length ? `, and to ${new Intl.ListFormat("en", { type: "conjunction" }).format(parts)} when you ask` : "";
});
const answered = computed(() => !!twin.value && twin.value.madeForKids !== null && twin.value.syntheticMedia !== null);

const CAME_BACK: Record<string, string> = {
  denied: "YouTube wasn't connected: access was declined at Google.",
  permissions: "YouTube wasn't connected: uploading videos and viewing the channel are both needed. Tick those boxes at Google.",
  expired: "Connecting took too long. Try again.",
  failed: "Google couldn't finish connecting. Try again.",
};
async function load(id: string) {
  state.value = null;
  error.value = null;
  msg.value = null;
  try {
    const r = await youtubeApi.get(id);
    if (props.pageId === id) state.value = r;
  } catch (e) {
    if (props.pageId === id) error.value = e instanceof Error ? e.message : String(e);
  }
}
watch(
  () => props.pageId,
  async (id) => {
    const back = typeof route.query.youtube === "string" ? route.query.youtube : null;
    await load(id);
    noChannel.value = back === "no-channel";
    if (!back) return;
    if (CAME_BACK[back]) msg.value = { ok: false, text: CAME_BACK[back] };
    // Said once: a reload doesn't repeat it.
    void router.replace({ query: { ...route.query, youtube: undefined }, hash: "#youtube" });
  },
  { immediate: true },
);

async function run(kind: NonNullable<typeof busy.value>, work: () => Promise<TwinState | void>, done?: string) {
  if (busy.value) return;
  busy.value = kind;
  msg.value = null;
  try {
    const r = await work();
    if (r) state.value = { on: r.on, asksMore: r.asksMore, policies: r.policies, channel: r.channel, pending: r.pending, others: r.others };
    if (done) msg.value = { ok: true, text: done };
  } catch (e) {
    msg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    busy.value = null;
  }
}
const connect = () =>
  run("connect", async () => {
    location.assign((await youtubeApi.connect(props.pageId)).url);
  });
const confirmChannel = () => run("confirm", () => youtubeApi.confirm(props.pageId, pending.value!.id), "Channel connected.");
const refuse = () => run("confirm", () => youtubeApi.dropPending(props.pageId));
function useAnother() {
  void refuse().then(() => {
    if (!pending.value) void connect();
  });
}

function change(choices: YouTubeChoices) {
  if (!twin.value) return;
  if (twin.value.autoSync) proposal.value = choices;
  else void run("save", () => youtubeApi.save(props.pageId, twin.value!.id, { ...choices, autoSync: false }));
}
const pick = ({ visibility, madeForKids, syntheticMedia }: YouTubeChoices) => ({ visibility, madeForKids, syntheticMedia });
function setAuto(on: boolean) {
  if (on) proposal.value = pick(twin.value!);
  else void run("save", () => youtubeApi.save(props.pageId, twin.value!.id, { ...pick(twin.value!), autoSync: false }), "Automatic sync is off. Videos you already confirmed still go to YouTube; stop one on its own page.");
}
async function agree() {
  await run("save", () => youtubeApi.save(props.pageId, twin.value!.id, { ...proposal.value!, autoSync: true, agreed: true }), "Automatic sync is on for new videos.");
  proposal.value = null;
}
async function disconnect() {
  const c = twin.value!;
  const others = state.value!.others;
  const listed = new Intl.ListFormat("en", { type: "disjunction" }).format(others.length > 4 ? [...others.slice(0, 3), "another Page"] : others);
  const warning = others.length ? `\n\nChannels under the same Google account lose access together. If ${listed} uses that account, reconnect there afterwards.` : "";
  if (!confirm(`Disconnect ${c.title} from ${props.pageName}? Its details, settings and upload records are deleted from Page Manager now, and unfinished uploads stop. Videos on YouTube stay there.${warning}`)) return;
  await run("disconnect", async () => {
    const r = await youtubeApi.disconnect(props.pageId);
    msg.value = r.toldGoogle ? { ok: true, text: `${c.title} is disconnected and its stored data deleted.` } : { ok: false, text: "Disconnected and deleted here, but Google couldn't be told. Remove the access in your Google Account too." };
    return r;
  });
}
</script>

<template>
  <section v-if="shown || error" class="border-t border-line pt-8" aria-labelledby="youtube">
    <h2 id="youtube" class="scroll-mt-4 text-section font-semibold">YouTube</h2>
    <p class="mt-1 max-w-[68ch] text-small text-fg-3">{{ twin ? "New videos can use these settings. You can change them for each video before posting." : "Connect the channel you already have to also post this Page's new videos there." }}</p>

    <p v-if="error" role="alert" class="mt-4 text-small text-bad">{{ error }} <button type="button" class="ml-1 font-medium text-accent hover:underline max-md:min-h-11" @click="load(pageId)">Try again</button></p>
    <span v-else-if="!state" class="bone mt-4 block h-[117px] max-w-[640px] rounded-md" aria-hidden="true" />

    <div v-else class="mt-4 grid max-w-[640px] gap-4">
      <template v-if="twin">
        <div class="flex flex-wrap items-center gap-3">
          <img v-if="twin.picture" :src="twin.picture" alt="" referrerpolicy="no-referrer" class="size-10 rounded-full object-cover" />
          <span v-else class="grid size-10 place-items-center rounded-full bg-raised text-fg-3"><Icon name="play" /></span>
          <div class="min-w-0 flex-1">
            <a :href="channelUrl(twin)" target="_blank" rel="noopener noreferrer" class="block truncate text-body font-medium hover:underline">{{ twin.title }}</a>
            <span v-if="twin.handle" class="block truncate text-cap text-fg-3">{{ twin.handle }}</span>
          </div>
          <button type="button" class="btn btn-ghost text-bad" :disabled="!!busy" @click="disconnect">{{ busy === "disconnect" ? "Disconnecting…" : "Disconnect" }}</button>
        </div>
        <div v-if="!state.on" class="notice notice-warn">YouTube is switched off for this workspace, so nothing is sent there.</div>
        <div v-else-if="twin.needsReconnect" class="notice notice-warn">
          YouTube no longer accepts the connection, so nothing is sent. Its stored data is deleted after 7 days.
          <button type="button" class="font-medium underline max-md:min-h-11" :disabled="!!busy" @click="connect">Reconnect</button>
        </div>
        <!-- Access not given yet (Figma 89 F): one line and one action, not a warning. -->
        <p v-else-if="more" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-fg-2">
          <Icon name="link" class="shrink-0 text-fg-3" />
          <span class="min-w-0 flex-1">Reconnect to {{ more }} here.</span>
          <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" :disabled="!!busy" @click="connect">{{ busy === "connect" ? "Opening Google…" : "Reconnect" }}</button>
        </p>
        <template v-if="state.on">
          <YouTubeChoicesFields :choices="twin" :disabled="!!busy" @change="change" />
          <div class="flex items-center gap-4 border-t border-line pt-4">
            <div class="min-w-0 flex-1">
              <p class="text-small font-medium">Automatic sync</p>
              <p class="text-cap text-fg-3">{{ answered || twin.autoSync ? "“Also post to YouTube” starts on for each new video in Uploads. You still confirm every post." : "Answer both questions above first." }}</p>
            </div>
            <Switch :on="twin.autoSync" label="Automatic sync" :disabled="!!busy || (!twin.autoSync && (!answered || twin.needsReconnect))" @change="setAuto" />
          </div>
        </template>
      </template>

      <div v-if="noChannel" class="text-small text-fg-2">
        <p class="font-medium text-fg">That Google account has no YouTube channel.</p>
        <p class="mt-1">
          Only you can create one, on YouTube: open
          <a href="https://support.google.com/youtube/answer/1646861" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">YouTube's steps to create a channel</a>, then connect again.
        </p>
      </div>
      <p v-if="state.on || twin" class="max-w-[68ch] text-small text-fg-2">
        Page Manager uses YouTube API Services to read the channel's name, handle, picture, videos and their numbers, and to upload the videos you confirm<template v-if="more || twin?.access.manage || twin?.access.analytics || (!twin && state.asksMore)">. Where you allow it at Google, it can also change or delete videos and read and answer comments when you ask, and read the channel's analytics</template>. By connecting, you agree to Page Manager's
        <template v-if="state.policies.terms && state.policies.privacy"
          ><a :href="state.policies.terms" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">Terms of Service</a> and
          <a :href="state.policies.privacy" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">Privacy Policy</a></template
        ><template v-else>terms and privacy policy</template>, and to the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">YouTube Terms of Service</a>. The
        <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">Google Privacy Policy</a> applies too. You can disconnect here, or remove access in your
        <a href="https://security.google.com/settings/security/permissions" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">Google Account</a>.
      </p>
      <div v-if="!twin">
        <button type="button" class="btn btn-secondary" :disabled="!!busy" @click="connect"><Icon name="link" /> {{ busy === "connect" ? "Opening Google…" : "Connect YouTube" }}</button>
      </div>

      <p v-if="msg" role="status" class="text-small" :class="msg.ok ? 'result-ok' : 'result-bad'">{{ msg.text }}</p>
    </div>

    <Modal :open="!!pending" title="Connect channel" width="440px" locked @close="refuse">
      <template #default="{ titleId }">
        <div v-if="pending" class="p-5">
          <h2 :id="titleId" class="text-section font-semibold break-words">Connect {{ pending.title }} to {{ pageName }}?</h2>
          <div class="mt-4 flex items-center gap-3">
            <img v-if="pending.picture" :src="pending.picture" alt="" referrerpolicy="no-referrer" class="size-12 rounded-full object-cover" />
            <span class="min-w-0"
              ><span class="block truncate text-body font-medium">{{ pending.title }}</span><span v-if="pending.handle" class="block truncate text-cap text-fg-3">{{ pending.handle }}</span></span
            >
          </div>
          <p class="mt-4 text-small text-fg-2">Page Manager will be able to upload videos to this channel{{ pendingExtras }}. Nothing is sent or changed until you confirm it.</p>
          <p v-if="msg && !msg.ok" role="alert" class="mt-3 text-small text-bad">{{ msg.text }}</p>
          <div class="mt-5 flex justify-end gap-2 max-md:flex-col-reverse">
            <button type="button" class="btn btn-ghost" :disabled="!!busy" @click="refuse">Cancel</button>
            <button type="button" class="btn btn-secondary" :disabled="!!busy" @click="useAnother">Choose another</button>
            <button type="button" class="btn btn-primary" data-autofocus :disabled="!!busy" @click="confirmChannel">{{ busy ? "Connecting…" : "Connect channel" }}</button>
          </div>
        </div>
      </template>
    </Modal>

    <Modal :open="!!proposal && !!twin" title="Automatic sync" width="500px" :locked="!!busy" @close="proposal = null">
      <template #default="{ titleId }">
        <div v-if="proposal && twin" class="overflow-y-auto p-5">
          <h2 :id="titleId" class="text-section font-semibold break-words">Include {{ twin.title }} with every new video?</h2>
          <ul class="mt-4 list-disc space-y-1.5 pl-5 text-small text-fg-2">
            <li>“Also post to YouTube” starts switched on for every new video you post to {{ pageName }} from Uploads. You see the channel and details and confirm each video, and can switch it off there.</li>
            <li>The YouTube title and description start as the video's own title and caption, shortened to fit. You can change them.</li>
            <li>
              Each one starts as <strong class="font-medium text-fg">{{ visibilityName(proposal.visibility) }}</strong
              >, <strong class="font-medium text-fg">{{ proposal.madeForKids ? "made for kids" : "not made for kids" }}</strong
              >, <strong class="font-medium text-fg">{{ proposal.syntheticMedia ? "with" : "without" }} realistic AI content</strong>. You can change this too.
            </li>
            <li v-if="proposal.visibility === 'public'">Public videos notify your subscribers. Scheduled ones go public at the same time as on Facebook.</li>
          </ul>
          <div class="mt-5 flex justify-end gap-2 max-md:flex-col-reverse">
            <button type="button" class="btn btn-ghost" :disabled="!!busy" @click="proposal = null">Cancel</button>
            <button type="button" class="btn btn-primary" :disabled="!!busy" @click="agree">{{ busy ? "Saving…" : twin.autoSync ? "Agree to the change" : "Turn on automatic sync" }}</button>
          </div>
        </div>
      </template>
    </Modal>
  </section>
</template>
