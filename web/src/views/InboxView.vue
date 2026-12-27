<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Drawer from "../components/Drawer.vue";
import Icon from "../components/Icon.vue";
import SkeletonRegion from "../components/SkeletonRegion.vue";
import PersonPanel from "../components/inbox/PersonPanel.vue";
import ThreadList from "../components/inbox/ThreadList.vue";
import ThreadPane from "../components/inbox/ThreadPane.vue";
import { ago } from "../format";
import { automationApi, clockOrDay, type AssistantState } from "../lib/automationApi";
import { inboxApi, type InboxList, type InboxThread, type ThreadDetail, type ThreadKind } from "../lib/inboxApi";
import { useAppStore } from "../stores/app";
import { useLiveStore } from "../stores/live";
import { isAway, onBack } from "../lib/attention";
import EmptyState from "../components/EmptyState.vue";
import NoPage from "../components/NoPage.vue";

/**
 * Inbox: Messenger chats and Page comments for the selected Page. AI drafts a reply from the conversation;
 * a person edits it and sends it. Nothing is sent automatically. Desktop shows list, thread and person side by
 * side; phones show the list on /inbox and one thread full screen on /inbox/:threadId.
 */
const props = defineProps<{ threadId?: string }>();
const store = useAppStore();
const live = useLiveStore();
const route = useRoute();
const router = useRouter();

const page = computed(() => store.selectedPage);
const kindFromRoute = (): ThreadKind => (route.query.kind === "comment" ? "comment" : "message");
const kind = ref<ThreadKind>(kindFromRoute());
watch(kind, (k) => (live.openKind = k), { immediate: true }); // lights the matching icon by the Page name
/** The icons by the Page name open what is waiting (?show=waiting): unread chats, or unanswered comments. */
const showWaiting = computed(() => !props.threadId && route.query.show === "waiting");

// ---- Clock (reply windows, "5m" labels) ------------------------------------------------------
const now = ref(Date.now());
const clockTimer = setInterval(() => (now.value = Date.now()), 30_000);

// ---- Person panel: a column on wide screens, a sheet from the name elsewhere ------------------
const wideQuery = window.matchMedia("(min-width: 1280px)");
const wide = ref(wideQuery.matches);
const onWide = (e: MediaQueryListEvent) => (wide.value = e.matches);
wideQuery.addEventListener("change", onWide);
const personOpen = ref(false);

// ---- List -----------------------------------------------------------------------------------
const list = ref<InboxList | null>(null);
const listLoading = ref(false);
const listError = ref<string | null>(null);
const refreshing = ref(false);
let listSeq = 0;

async function loadList(o: { force?: boolean; quiet?: boolean; stored?: boolean } = {}) {
  const p = page.value;
  if (!p) return;
  const seq = ++listSeq;
  const k = kind.value;
  if (!o.quiet) listLoading.value = true;
  if (o.force) refreshing.value = true;
  try {
    const r = o.force ? await inboxApi.refresh(p.id, k) : await inboxApi.list(p.id, k, o.stored);
    if (seq !== listSeq) return;
    list.value = r;
    listError.value = null;
    // Keep the open thread fresh when something new arrived in it. Reading marks it read, so only when someone can see it.
    const row = detail.value && r.threads.find((t) => t.id === detail.value!.thread.id);
    if (row && !document.hidden && detail.value && (row.lastActivityAt !== detail.value.thread.lastActivityAt || row.handler !== detail.value.thread.handler || row.handedOverAt !== detail.value.thread.handedOverAt || row.draftAt !== (detail.value.draft?.updatedAt ?? null))) void loadDetail(row.id, true);
  } catch (e) {
    if (seq === listSeq) listError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (seq === listSeq) {
      listLoading.value = false;
      refreshing.value = false;
    }
  }
}

const threads = computed(() => (list.value && list.value.kind === kind.value ? list.value.threads : []));
/** Loaded, and this half of the Inbox has nothing at all: one empty state in place of an empty list beside an empty chat. */
const nothingYet = computed(() => !props.threadId && !listError.value && list.value?.kind === kind.value && !threads.value.length && !(youtube.value && (youtube.value.reconnect || !youtube.value.canRead)) && !instagramProblem.value);
const counts = computed(() => live.of(page.value?.id));
const sync = computed(() => list.value?.sync ?? null);
const permissionBlocked = computed(() => !!sync.value?.permissionMissing && !threads.value.length && !youtube.value && !instagram.value);
/** The Page's YouTube channel on Comments, for the super admin (Figma 89 D); null otherwise. */
const youtube = computed(() => (list.value?.kind === kind.value ? (list.value.youtube ?? null) : null));
/** The same for its Instagram account (Figma 104). */
const instagram = computed(() => (list.value?.kind === kind.value ? (list.value.instagram ?? null) : null));
const instagramProblem = computed(() => {
  const i = instagram.value;
  return !i ? null : i.reconnect ? "Instagram comments need the Page reconnected." : !i.canRead ? "Instagram comments need one more permission." : i.error;
});
const emptyComments = computed(() => {
  const more = [youtube.value && `${youtube.value.channel}’s videos`, instagram.value && `@${instagram.value.account}`].filter(Boolean);
  return `Comments on ${["this Page’s posts", ...more].join(", ").replace(/, ([^,]+)$/, " and $1")} appear here, ready to answer.`;
});

function switchKind(k: ThreadKind) {
  if (k === kind.value && !props.threadId) return;
  void router.push({ name: "inbox", query: k === "comment" ? { kind: "comment" } : {} });
}

// ---- The assistant on this Page (Figma 53): on or in test, and paused or not ------------------
const assistant = ref<AssistantState | null>(null);
const assistantBusy = ref(false);
async function loadAssistant() {
  const id = page.value?.id;
  if (!id) return;
  try {
    const s = await automationApi.state(id);
    if (id === page.value?.id) assistant.value = s;
  } catch {
    /* the Inbox works without it; the next check tries again */
  }
}
const assistantLine = computed(() => {
  const a = assistant.value;
  if (!a || a.mode === "off" || kind.value !== "message") return null;
  const p = a.paused;
  if (p) return { text: p.by ? `Assistant paused by ${p.by.split(/\s+/)[0]}` : "Assistant paused itself", title: p.by ? `Since ${clockOrDay(p.at)}` : (p.reason ?? ""), paused: true };
  return { text: a.mode === "on" ? "Assistant on" : "Assistant in Test", title: a.mode === "test" ? "It writes drafts and sends nothing" : "", paused: false };
});
async function toggleAssistant() {
  const id = page.value?.id;
  if (!id || assistantBusy.value) return;
  assistantBusy.value = true;
  try {
    const s = await (assistantLine.value?.paused ? automationApi.resume(id) : automationApi.pause(id));
    if (id !== page.value?.id) return; // another Page is open now
    assistant.value = s;
    listError.value = null;
    void loadList({ quiet: true, stored: true });
    if (detail.value) void loadDetail(detail.value.thread.id, true);
  } catch (e) {
    if (id === page.value?.id) listError.value = e instanceof Error ? e.message : String(e);
  } finally {
    assistantBusy.value = false;
  }
}

// ---- One thread -----------------------------------------------------------------------------
const detail = ref<ThreadDetail | null>(null);
const detailLoading = ref(false);
const detailError = ref<string | null>(null);
let detailSeq = 0;

async function loadDetail(id: string, quiet = false) {
  const seq = ++detailSeq;
  if (!quiet) {
    detailLoading.value = true;
    detailError.value = null;
  }
  try {
    const d = await inboxApi.thread(id);
    if (seq !== detailSeq) return;
    detail.value = d;
    const row = list.value?.threads.find((t) => t.id === id);
    if (row?.unread && list.value) {
      row.unread = false;
      void live.refresh();
    }
    if (d.thread.kind !== kind.value) {
      kind.value = d.thread.kind;
      void loadList();
    }
  } catch (e) {
    if (seq !== detailSeq) return;
    if (!quiet) {
      detail.value = null;
      detailError.value = e instanceof Error ? e.message : String(e);
    }
  } finally {
    if (seq === detailSeq) detailLoading.value = false;
  }
}

function onUpdated(d: ThreadDetail) {
  detail.value = d;
  void loadList({ quiet: true });
  void live.refresh();
}
function onDraft(has: boolean) {
  const row = list.value?.threads.find((t) => t.id === detail.value?.thread.id);
  if (row) row.hasDraft = has;
}

// ---- Routing and Page changes -----------------------------------------------------------------
watch(
  () => props.threadId,
  (id) => {
    personOpen.value = false;
    if (id) void loadDetail(id);
    else {
      detailSeq++;
      detail.value = null;
      detailError.value = null;
    }
  },
  { immediate: true },
);
watch(
  () => route.query.kind,
  () => {
    if (props.threadId) return;
    const k = kindFromRoute();
    if (k !== kind.value) {
      kind.value = k;
      void loadList();
    }
  },
);
watch(
  () => page.value?.id,
  (id, before) => {
    if (!id || id === before) return;
    list.value = assistant.value = null;
    void loadAssistant();
    if (detail.value && detail.value.thread.pageId !== id) void router.replace({ name: "inbox", query: kind.value === "comment" ? { kind: "comment" } : {} });
    void loadList();
  },
);

// Something changed on this Page (a live update, or the 15-second check): show it from what is stored.
watch(
  () => [page.value?.id, live.of(page.value?.id).rev] as const,
  ([id, rev], [idBefore, before]) => {
    if (id && id === idBefore && before && rev > before) {
      void loadList({ quiet: true, stored: true });
      void loadAssistant();
    }
  },
);
const stopOnBack = onBack(() => void loadList({ quiet: true, stored: true }));
function onFilter(waiting: boolean) {
  if (showWaiting.value && !waiting) void router.replace({ name: "inbox", query: kind.value === "comment" ? { kind: "comment" } : {} });
}

// Re-check every minute while the Inbox is open and visible; the server syncs with Facebook at most once a minute.
const poll = setInterval(() => {
  if (isAway()) return;
  void loadList({ quiet: true });
  void loadAssistant();
}, 60_000);
onMounted(() => {
  void loadList();
  void loadAssistant();
});
onBeforeUnmount(() => {
  clearInterval(poll);
  stopOnBack();
  live.openKind = null;
  clearInterval(clockTimer);
  wideQuery.removeEventListener("change", onWide);
});

// ---- Status bar -----------------------------------------------------------------------------
const statusLine = computed(() => {
  const parts: string[] = [];
  if (kind.value === "message" && counts.value.message) parts.push(`${counts.value.message} waiting`);
  if (kind.value === "comment" && counts.value.comment) parts.push(`${counts.value.comment} ${counts.value.comment === 1 ? "comment" : "comments"} without a reply`);
  if (sync.value?.syncedAt) parts.push(`last synced ${ago(sync.value.syncedAt)}`);
  return parts.join(" · ");
});
/** Which comments the list shows. With Instagram chosen and nothing stored, the list itself says what is wrong. */
const listSource = ref<"all" | InboxThread["source"]>("all");
const syncProblem = computed(() => (sync.value?.error && !permissionBlocked.value ? `Couldn't sync: ${sync.value.error}` : youtube.value?.error ? `Couldn't sync: YouTube: ${youtube.value.error}` : listSource.value === "instagram" && !threads.value.some((t) => t.source === "instagram") ? null : instagramProblem.value));
/** Who a reply goes out as: the channel or the account on its own comments, the Page elsewhere. */
const replyName = computed(() => {
  const account = detail.value?.thread.source === "instagram" ? (page.value?.instagram?.username ?? list.value?.instagram?.account) : null;
  if (account) return `@${account}`;
  return detail.value?.thread.source === "youtube" ? (page.value?.youtube?.title ?? list.value?.youtube?.channel ?? pageName.value) : pageName.value;
});
const pageName = computed(() => page.value?.name ?? "the Page");
</script>

<template>
  <div class="-mx-4 -mt-4 flex flex-col md:-mx-6 md:-my-6 md:h-dvh lg:-mx-8">
    <header class="flex items-center gap-3 border-b border-line px-4 py-3 md:px-6 md:py-4">
      <h1 class="flex-1 text-page font-semibold">Inbox</h1>
      <p v-if="page?.connected && assistantLine" class="flex items-center gap-2.5 text-small" :title="assistantLine.title || undefined">
        <span class="max-md:sr-only" :class="assistantLine.paused ? 'text-warn' : 'text-fg-2'">{{ assistantLine.text }}</span>
        <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11 max-md:w-min max-md:px-1 max-md:text-left max-md:leading-tight" :aria-label="`${assistantLine.paused ? 'Resume' : 'Pause'} the assistant`" :disabled="assistantBusy" @click="toggleAssistant">{{ assistantLine.paused ? "Resume" : "Pause" }}<span class="md:hidden">{{ " assistant" }}</span></button>
      </p>
      <div v-if="page?.connected" role="tablist" aria-label="Inbox" class="flex rounded-md border border-line p-0.5">
        <button
          v-for="k in ['message', 'comment'] as const"
          :key="k"
          type="button"
          role="tab"
          :aria-selected="kind === k"
          class="flex h-8 items-center gap-1.5 rounded px-3 text-small font-medium max-md:h-10"
          :class="kind === k ? 'bg-raised text-fg' : 'text-fg-2 hover:text-fg'"
          @click="switchKind(k)"
        >
          {{ k === "message" ? "Messages" : "Comments" }}
        </button>
      </div>
    </header>

    <div v-if="!page" class="flex flex-1 flex-col justify-center"><NoPage /></div>
    <div v-else-if="!page.connected" class="flex flex-1 flex-col justify-center">
      <EmptyState graphic="connect" :title="`${page.name} isn’t connected`" :text="store.isOwner ? 'Its Inbox loads once the Page has a token.' : 'Ask the super admin to connect it, and its Inbox loads here.'">
        <RouterLink v-if="store.isOwner" to="/settings" class="btn btn-secondary max-md:h-11">Connect it in Settings</RouterLink>
      </EmptyState>
    </div>

    <!-- State C: the token can't read this half of the Inbox yet. -->
    <section v-else-if="permissionBlocked" class="flex max-w-[620px] flex-1 flex-col items-start gap-3 px-4 py-6 md:px-6" aria-labelledby="perm-h">
      <h2 id="perm-h" class="text-section font-semibold">Connect {{ kind === "message" ? "Messenger" : "comments" }} for {{ page.name }}</h2>
      <p class="text-small text-fg-2">
        The Page token is missing {{ sync!.permissions.join(", ") }}.
        {{ store.isOwner ? "Paste a token that has them in Settings, then refresh." : "Ask the super admin to add them to the Page token." }}
      </p>
      <div class="flex flex-wrap gap-2">
        <RouterLink v-if="store.isOwner" to="/settings" class="btn btn-primary">Open Settings</RouterLink>
        <button type="button" class="btn btn-ghost" :disabled="refreshing" @click="loadList({ force: true })">{{ refreshing ? "Checking…" : "Check again" }}</button>
      </div>
      <p v-if="kind === 'message'" class="text-cap text-fg-3">Until Meta approves the app (Advanced Access), only people with a role on the app can be messaged.</p>
    </section>

    <div v-else-if="nothingYet" class="flex flex-1 flex-col justify-center">
      <EmptyState v-if="kind === 'message'" graphic="messages" title="No messages yet" text="When someone messages this Page, the chat appears here." />
      <EmptyState v-else graphic="comments" title="No comments yet" :text="emptyComments" />
    </div>

    <div
      v-else
      class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] md:grid-cols-[300px_minmax(0,1fr)] lg:grid-cols-[var(--list)_minmax(0,1fr)]"
      :class="{ 'xl:grid-cols-[var(--list)_minmax(0,1fr)_260px]': detail && wide }"
      :style="{ '--list': page.youtube || page.instagram ? '380px' : '320px' }"
    >
      <!-- List: wider where comments come from several places, so the dropdown and the filters share a row -->
      <aside aria-label="Conversations" class="flex min-h-0 min-w-0 flex-col md:border-r md:border-line" :class="{ 'max-md:hidden': threadId }">
        <p v-if="listError" role="alert" class="px-4 pt-3 text-small text-bad">{{ listError }}</p>
        <ThreadList v-model:source="listSource" :threads="threads" :kind="kind" :selected-id="threadId ?? null" :loading="listLoading" :now="now" :waiting="showWaiting" :page-id="page.id" :youtube="youtube" :instagram="instagram" :refreshing="refreshing" class="min-h-0 flex-1" @filter="onFilter" @retry="loadList({ force: true })" />
      </aside>

      <!-- Thread: full screen on phones -->
      <section
        aria-label="Conversation"
        class="flex min-h-0 min-w-0 flex-col bg-app"
        :class="threadId ? 'max-md:fixed max-md:inset-0 max-md:z-40 max-md:pt-[env(safe-area-inset-top)]' : 'max-md:hidden'"
      >
        <SkeletonRegion v-if="detailLoading && !detail" label="Loading the conversation…" class="flex min-h-0 flex-1 flex-col">
          <div class="flex h-14 items-center border-b border-line px-4 md:px-6"><span class="bone h-4 w-40" /></div>
          <div class="flex flex-col gap-4 px-4 py-4 md:px-6">
            <span class="bone h-3 w-16" />
            <span class="bone h-9 w-2/3 rounded-lg" />
            <span class="bone h-9 w-1/2 self-end rounded-lg" />
            <span class="bone h-9 w-3/5 rounded-lg" />
          </div>
        </SkeletonRegion>
        <div v-else-if="detailError" class="flex flex-col items-start gap-3 px-4 py-6 md:px-6">
          <p role="alert" class="text-small text-bad">{{ detailError }}</p>
          <RouterLink :to="{ name: 'inbox', query: kind === 'comment' ? { kind: 'comment' } : {} }" class="btn btn-secondary">Back to Inbox</RouterLink>
        </div>
        <ThreadPane
          v-else-if="detail"
          :detail="detail"
          :page-name="replyName"
          :now="now"
          :person-button="!wide"
          :assistant="assistant"
          @updated="onUpdated"
          @draft="onDraft"
          @person="personOpen = true"
        />
        <p v-else-if="threads.length" class="px-6 py-6 text-small text-fg-3">Choose a conversation.</p>
      </section>

      <!-- Person -->
      <aside v-if="detail && wide" aria-label="Person" class="min-h-0 overflow-y-auto border-l border-line [scrollbar-width:thin]">
        <PersonPanel :detail="detail" :page-name="replyName" />
      </aside>
    </div>

    <!-- Docked status bar -->
    <footer v-if="page?.connected && (statusLine || syncProblem)" class="flex min-h-9 items-center gap-3 border-t border-line px-4 py-1.5 text-cap text-fg-3 md:px-6" :class="{ 'max-md:hidden': threadId }">
      <span v-if="syncProblem" class="min-w-0 flex-1 truncate text-bad" role="status">{{ syncProblem }}</span>
      <span v-else class="tnum min-w-0 flex-1 truncate">{{ statusLine }}</span>
      <button type="button" class="flex items-center gap-1 hover:text-fg max-md:min-h-11" :disabled="refreshing" @click="loadList({ force: true })">
        <Icon name="refresh" :size="14" /> {{ refreshing ? "Syncing…" : "Refresh" }}
      </button>
    </footer>

    <Drawer v-if="!wide" :open="personOpen && !!detail" :title="detail?.thread.personName || 'Person'" @close="personOpen = false">
      <PersonPanel v-if="detail" :detail="detail" :page-name="replyName" in-drawer />
    </Drawer>
  </div>
</template>
