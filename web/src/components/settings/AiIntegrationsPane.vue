<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { ago } from "../../format";
import { aiIntegrationsApi, deletes, firstName, lookAt, maker, platformOf, resultLink, SCOPE_NAMES, wordsOf, type Action, type Connection, type LoggedAction, type Overview, type Scope } from "../../lib/aiIntegrations";
import { useAppStore } from "../../stores/app";
import { isAway, onBack } from "../../lib/attention";
import EmptyState from "../EmptyState.vue";
import Icon from "../Icon.vue";
import Modal from "../Modal.vue";
import ModelLogo from "../ModelLogo.vue";
import AiIntegrationsSkeleton from "../skeletons/AiIntegrationsSkeleton.vue";
import AiConnection from "./AiConnection.vue";
import AiWaitingItem from "./AiWaitingItem.vue";

/**
 * Settings › AI integrations (Figma 83): the address to give an AI app, what waits for a yes, the connected apps and
 * what they did. With `id`, one app. Phones get what waits, because AI apps link here for that.
 */
const props = defineProps<{ id?: string }>();

const data = ref<Overview | null>(null);
const activity = ref<LoggedAction[]>([]);
const older = ref<string | null>(null);
const error = ref(false);
const skeleton = useSkeleton(() => !data.value && !error.value);
/** Answered during this visit: they keep their place and show what came of them. */
const answered = ref<LoggedAction[]>([]);

/** The server drops a message's text once it is answered; here it stays until the person leaves. */
const keepText = (a: LoggedAction, now?: Action): LoggedAction => (now ? { ...a, ...now, input: a.input } : a);

async function load() {
  try {
    const [overview, log] = await Promise.all([aiIntegrationsApi.overview(), aiIntegrationsApi.activity()]);
    // Older lines already on the screen stay; the newest page replaces its own part.
    const oldest = log.actions.at(-1)?.createdAt;
    const kept = log.next && oldest ? activity.value.filter((a) => a.createdAt < oldest) : [];
    if (!kept.length) older.value = log.next;
    activity.value = [...log.actions, ...kept];
    data.value = overview;
    answered.value = answered.value.map((a) => keepText(a, log.actions.find((x) => x.id === a.id && x.status !== "waiting")));
    error.value = false;
  } catch {
    if (!data.value) error.value = true; // otherwise the last known state stays until the next try
  }
}
let timer: number | undefined;
let stopOnBack = () => {};
onMounted(() => {
  void load();
  timer = window.setInterval(() => !isAway() && void load(), 15_000);
  stopOnBack = onBack(() => void load());
});
onBeforeUnmount(() => {
  window.clearInterval(timer);
  stopOnBack();
});

const waiting = computed(() =>
  [...(data.value?.waiting.filter((a) => !answered.value.some((x) => x.id === a.id)) ?? []), ...answered.value].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
);
/** Videos asked for as one list show as one line that leads to the list (Figma 109 D); everything else is answered here. */
const single = computed(() => waiting.value.filter((a) => !a.groupId || a.status !== "waiting"));
const lists = computed(() => {
  const found = new Map<string, { id: string; app: string; n: number; going: boolean; scheduling: boolean; deleting: boolean; createdAt: string }>();
  for (const a of waiting.value) {
    if (!a.groupId || a.status !== "waiting") continue;
    const l = found.get(a.groupId) ?? { id: a.groupId, app: a.app, n: 0, going: !!a.going, scheduling: true, deleting: a.tool === "delete_post", createdAt: a.createdAt };
    found.set(a.groupId, { ...l, n: l.n + 1, scheduling: l.scheduling && !!a.input.scheduled_for });
  }
  return [...found.values()];
});
const listTitle = (l: { app: string; n: number; going: boolean; scheduling: boolean; deleting: boolean }) => {
  if (l.deleting) return l.going ? `${l.app} is deleting ${l.n === 1 ? "1 more scheduled post" : `${l.n} more scheduled posts`}` : `${l.app} wants to delete ${l.n === 1 ? "1 scheduled post" : `${l.n} scheduled posts`}`;
  const videos = l.n === 1 ? "1 video" : `${l.n} videos`;
  return l.going ? `${l.app} is ${l.scheduling ? "scheduling" : "posting"} ${l.n === 1 ? "1 more video" : `${l.n} more videos`}` : `${l.app} wants to ${l.scheduling ? "schedule" : "post"} ${videos}`;
};
/** One main action per view: the first that isn't a deletion. */
const first = computed(() => lists.value.length ? undefined : single.value.find((a) => a.status === "waiting" && !deletes(a) && (a.tool !== "send_message" || a.chat?.replyUntil))?.id);
function settled(a: LoggedAction, r: Action) {
  answered.value = [...answered.value.filter((x) => x.id !== a.id), keepText(a, r)];
  void load();
}

const connection = computed(() => data.value?.connections.find((c) => c.id === props.id) ?? null);
function changed(c: Connection) {
  if (data.value) data.value = { ...data.value, connections: data.value.connections.map((x) => (x.id === c.id ? c : x)) };
}
function revoked(id: string) {
  if (data.value) data.value = { ...data.value, connections: data.value.connections.filter((c) => c.id !== id), waiting: data.value.waiting.filter((a) => a.connectionId !== id) };
  void load();
}
function about(c: Connection) {
  const names = data.value!.pages.filter((p) => c.pageIds.includes(p.id)).map((p) => p.name);
  const may = (Object.keys(SCOPE_NAMES) as Scope[]).filter((s) => c.scopes.includes(s)).map((s) => SCOPE_NAMES[s].charAt(0).toLowerCase() + SCOPE_NAMES[s].slice(1)).join(", ");
  return `${names.length === 1 ? names[0] : `${names.length} Pages`}  ·  ${may.charAt(0).toUpperCase()}${may.slice(1)}`;
}

const copied = ref<string | null>(null);
async function copy() {
  try {
    await navigator.clipboard.writeText(data.value!.endpoint);
    copied.value = "Copied";
  } catch {
    copied.value = "Couldn't copy"; // clipboard blocked by the browser; the address can still be selected
  }
  window.setTimeout(() => (copied.value = null), 2_000);
}

// ---- Activity ----
const log = computed(() => activity.value.filter((a) => a.status !== "waiting"));
const title = (tool: string) => data.value?.tools.find((t) => t.name === tool)?.title ?? tool;
const OUTCOME: Partial<Record<Action["status"], { text: string; tone: string }>> = {
  running: { text: "Sending", tone: "text-fg-2" },
  unknown: { text: "May have gone through", tone: "text-warn" },
  failed: { text: "Failed", tone: "text-bad" },
  refused: { text: "Not allowed", tone: "text-fg-3" },
  declined: { text: "Declined", tone: "text-fg-3" },
};
/** For a message: who it went to, never what was said. */
const detail = (a: LoggedAction) => [a.pageName, a.tool === "send_message" ? a.input.person : a.summary && wordsOf(a)].filter(Boolean).join(": ");
const outcome = (a: LoggedAction) => (a.error?.startsWith("Moved to the Inbox") ? { text: "Moved to Inbox", tone: "text-fg-3" } : OUTCOME[a.status]);
const store = useAppStore();
const chatOf = (a: LoggedAction) => ({ name: "inbox-thread", params: { threadId: a.input.chat_id } });
const asked = ref<LoggedAction | null>(null);
const loadingOlder = ref(false);
const olderFailed = ref(false);
async function showOlder() {
  if (!older.value) return;
  loadingOlder.value = true;
  olderFailed.value = false;
  try {
    const r = await aiIntegrationsApi.activity(older.value);
    activity.value = [...activity.value, ...r.actions.filter((a) => !activity.value.some((x) => x.id === a.id))];
    older.value = r.next;
  } catch {
    olderFailed.value = true;
  } finally {
    loadingOlder.value = false;
  }
}

const head = "border-b border-line px-4 py-3.5 text-section font-semibold lg:px-6";
</script>

<template>
  <AiIntegrationsSkeleton v-if="skeleton" :class="{ 'mt-[62px]': !id }" class="max-md:mt-0" />
  <p v-else-if="error" role="alert" class="flex items-center gap-3 border-y border-line px-4 py-6 text-small text-fg-2 lg:px-6">
    Couldn't load AI integrations.
    <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" @click="load">Try again</button>
  </p>

  <template v-else-if="data && id">
    <AiConnection v-if="connection" :key="connection.id" :connection="connection" :overview="data" class="fade-in" @changed="changed" @revoked="revoked" />
    <p v-else class="flex items-center gap-3 border-y border-line px-4 py-6 text-small text-fg-2 lg:px-6">
      This app isn't connected any more.
      <RouterLink :to="{ name: 'ai-integrations' }" class="font-medium text-accent hover:underline">All AI integrations</RouterLink>
    </p>
  </template>

  <div v-else-if="data" class="fade-in">
    <header class="px-4 pb-4 max-md:hidden lg:px-6">
      <h2 class="text-section font-semibold">AI integrations</h2>
      <p class="mt-1 text-small text-fg-3">Connect ChatGPT, Claude or another AI app to your Pages.</p>
    </header>

    <dl v-if="data.connections.length" class="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-b border-line px-4 py-3 max-md:hidden lg:px-6">
      <dt class="w-[180px] text-body text-fg-2">Server address</dt>
      <dd class="flex min-w-0 flex-1 basis-[280px] items-center gap-4">
        <span class="min-w-0 flex-1 font-mono text-small break-all select-all">{{ data.endpoint }}</span>
        <button type="button" class="btn btn-secondary min-w-[92px]" @click="copy"><Icon :name="copied === 'Copied' ? 'check' : 'copy'" :size="14" /><span role="status">{{ copied ?? "Copy" }}</span></button>
      </dd>
    </dl>

    <section v-if="waiting.length" aria-labelledby="waiting-h">
      <h2 id="waiting-h" :class="head" class="max-md:border-0 max-md:p-0 max-md:text-page">Waiting for you</h2>
      <ul>
        <li v-for="l in lists" :key="l.id" class="border-b border-line">
          <RouterLink :to="{ name: 'approve-list', params: { id: l.id } }" class="group flex min-h-16 items-center gap-4 px-4 py-3 max-md:px-0 lg:px-6">
            <span class="min-w-0 flex-1">
              <span class="tnum block truncate text-body font-medium text-fg group-hover:underline max-md:text-[17px] max-md:leading-[22px]">{{ listTitle(l) }}</span>
              <span class="mt-0.5 block truncate text-small text-fg-3">{{ ago(l.createdAt) }}</span>
            </span>
            <Icon name="chevron-right" :size="16" class="shrink-0 text-fg-3" />
          </RouterLink>
        </li>
        <AiWaitingItem v-for="a in single" :key="a.id" :action="a" :primary="a.id === first" @settled="settled(a, $event)" @stale="load" />
      </ul>
    </section>
    <EmptyState v-else class="md:hidden" graphic="done" title="Nothing is waiting for you" text="Connected apps and their activity are on a larger screen." />

    <section v-if="data.connections.length" aria-labelledby="apps-h" class="max-md:hidden">
      <h2 id="apps-h" :class="head">Connected apps</h2>
      <ul>
        <li v-for="c in data.connections" :key="c.id" class="border-b border-line">
          <RouterLink :to="{ name: 'ai-integration', params: { id: c.id } }" class="flex items-center gap-4 px-4 py-3 outline-offset-[-2px] hover:bg-raised/40 lg:px-6">
            <ModelLogo :provider="maker(c.clientId)" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-body font-medium">{{ c.clientName }}</span>
              <span class="mt-0.5 block truncate text-small whitespace-pre text-fg-3">{{ about(c) }}</span>
            </span>
            <span class="shrink-0 text-small text-fg-3">Used {{ ago(c.lastUsedAt) }}</span>
            <Icon name="chevron-right" class="text-fg-2" />
          </RouterLink>
        </li>
      </ul>
    </section>
    <EmptyState v-else class="border-y border-line max-md:hidden" graphic="connect" title="No AI app is connected" text="Copy the server address and add it in ChatGPT as a custom MCP server.">
      <p class="-mt-1 font-mono text-small break-all text-fg-2 select-all">{{ data.endpoint }}</p>
      <button type="button" class="btn btn-secondary min-w-[118px]" @click="copy"><span role="status">{{ copied ?? "Copy address" }}</span></button>
    </EmptyState>

    <section v-if="log.length" aria-labelledby="activity-h" class="@container max-md:hidden">
      <h2 id="activity-h" :class="head">Activity</h2>
      <ul>
        <li v-for="a in log" :key="a.id" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-b border-line px-4 py-2.5 lg:px-6 @2xl:grid-cols-[200px_minmax(0,1fr)_auto_80px]">
          <span class="truncate text-body">{{ title(a.tool) }}</span>
          <span class="truncate text-body text-fg-2 @max-2xl:col-start-1 @max-2xl:text-small">{{ detail(a) }}</span>
          <span class="text-right text-small whitespace-nowrap @max-2xl:col-start-2 @max-2xl:row-start-1">
            <a v-if="a.status === 'done' && resultLink(a)" :href="resultLink(a)!" target="_blank" rel="noopener noreferrer" class="font-medium text-accent hover:underline">Open on {{ platformOf(a) }}</a>
            <RouterLink v-else-if="a.status === 'done' && a.tool === 'send_message'" :to="chatOf(a)" class="font-medium text-accent hover:underline" @click="a.pageId && store.selectPage(a.pageId)">Open in Inbox</RouterLink>
            <button v-else-if="a.error && outcome(a)" type="button" class="font-medium hover:underline" :class="outcome(a)!.tone" aria-haspopup="dialog" @click="asked = a">{{ outcome(a)!.text }}</button>
            <span v-else-if="OUTCOME[a.status]" :class="OUTCOME[a.status]!.tone">{{ OUTCOME[a.status]!.text }}</span>
          </span>
          <span class="tnum text-right text-small whitespace-nowrap text-fg-3 @max-2xl:col-start-2 @max-2xl:row-start-2">{{ ago(a.createdAt) }}</span>
        </li>
      </ul>
      <div v-if="older" class="flex items-center gap-3 border-b border-line px-1 py-2.5 lg:px-3">
        <button type="button" class="btn btn-ghost" :disabled="loadingOlder" @click="showOlder">{{ loadingOlder ? "Loading…" : "Show older" }}</button>
        <span v-if="olderFailed" role="alert" class="result-bad text-small">Couldn't load them. Try again.</span>
      </div>
    </section>

    <Modal v-slot="{ titleId }" :open="!!asked" title="What happened" width="440px" @close="asked = null">
      <div v-if="asked" class="p-5">
        <h2 :id="titleId" class="text-section font-semibold">{{ outcome(asked)?.text }}</h2>
        <p class="mt-3 text-small wrap-anywhere text-fg-2">
          {{ asked.status !== "unknown" ? asked.error : asked.tool === "send_message" ? `Facebook didn’t answer, so ${firstName(asked.input.person ?? "Messenger user")} may have this reply. It is never sent twice by itself.` : platformOf(asked) !== "Facebook" ? `${platformOf(asked)} didn’t answer, so this may have gone through. It is never sent twice by itself.` : "Facebook didn’t answer, so this post may be on the Page. It is never sent twice by itself." }}
        </p>
        <div class="mt-4 flex justify-end gap-2">
          <button type="button" class="btn btn-ghost" @click="asked = null">Close</button>
          <RouterLink v-if="asked.status === 'unknown' && asked.tool === 'send_message'" :to="chatOf(asked)" data-autofocus class="btn btn-secondary" @click="asked.pageId && store.selectPage(asked.pageId)">Look at the chat</RouterLink>
          <a v-else-if="asked.status === 'unknown' && asked.pageId" :href="lookAt(asked).url" target="_blank" rel="noopener noreferrer" data-autofocus class="btn btn-secondary">{{ lookAt(asked).label }}</a>
        </div>
      </div>
    </Modal>
  </div>
</template>
