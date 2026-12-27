<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { isWaiting, personOf, SOURCE_NAMES, type InboxThread, type InstagramInbox, type ThreadKind, type YouTubeInbox } from "../../lib/inboxApi";
import Avatar from "../Avatar.vue";
import Icon from "../Icon.vue";
import { listTime, postTitle } from "./time";
import EmptyState from "../EmptyState.vue";
import Dropdown from "../Dropdown.vue";
import SourceMark from "./SourceMark.vue";

/**
 * The conversation list: filter chips, then one row per thread. The row is the link. On a Page with a YouTube
 * channel or an Instagram account all comments sit in one list, each row marked with where it came from, and a dropdown
 * chooses a side (Figma 104 A).
 */
const props = defineProps<{ threads: InboxThread[]; kind: ThreadKind; selectedId: string | null; loading: boolean; now: number; waiting?: boolean; pageId: string; youtube?: YouTubeInbox | null; instagram?: InstagramInbox | null; refreshing?: boolean }>();
const emit = defineEmits<{ filter: [waiting: boolean]; retry: [] }>();

type Filter = "all" | "unread" | "needs" | "unanswered" | "hidden";
/** The filter an icon by the Page name opens. */
const waitingFilter = (): Filter => (props.kind === "message" ? "unread" : "unanswered");
const filter = ref<Filter>(props.waiting ? waitingFilter() : "all");
watch([() => props.kind, () => props.waiting], ([kind, waiting], [before]) => {
  if (waiting) filter.value = waitingFilter();
  else if (kind !== before) filter.value = "all";
});
function pick(f: Filter) {
  filter.value = f;
  emit("filter", f === waitingFilter());
}

// ---- Where from (comments, when the Page has a YouTube channel or an Instagram account) ---------
type Source = "all" | InboxThread["source"];
const sided = computed(() => props.kind === "comment" && !!(props.youtube || props.instagram));
const source = defineModel<Source>("source", { default: "all" });
const sources = computed(() => [
  { value: "all" as Source, label: "All sources" },
  { value: "facebook" as Source, label: "Facebook" },
  ...(props.youtube ? [{ value: "youtube" as Source, label: "YouTube" }] : []),
  ...(props.instagram ? [{ value: "instagram" as Source, label: "Instagram" }] : []),
]);
watch([sided, sources], ([on, list]) => (!on || !list.some((s) => s.value === source.value)) && (source.value = "all"));
const ofSource = computed(() => (!sided.value || source.value === "all" ? props.threads : props.threads.filter((t) => t.source === source.value)));
/** The chosen side can't be read: one line and one action in place of its comments. */
const blocked = computed(() => {
  if (!sided.value) return null;
  const settings = (hash: string) => ({ name: "settings-page", params: { pageId: props.pageId }, hash });
  const [yt, ig] = [props.youtube, props.instagram];
  if (source.value === "youtube" && yt && (yt.reconnect || !yt.canRead)) return { text: yt.reconnect ? "YouTube needs to be reconnected." : "Reconnect YouTube to read and answer its comments here.", action: "Reconnect YouTube", icon: "alert" as const, tone: "text-warn", to: settings("#youtube") };
  if (source.value !== "instagram" || !ig) return null;
  if (ig.reconnect) return { text: "The Page needs to be reconnected.", action: "Open settings", icon: "alert" as const, tone: "text-warn", to: settings("#instagram") };
  if (!ig.canRead) return { text: "Instagram comments need one more permission.", action: "Open settings", icon: "link" as const, tone: "text-fg-2", to: settings("#instagram") };
  return ig.error && !ofSource.value.length ? { text: "Couldn’t load comments from Instagram.", action: "Try again", icon: "alert" as const, tone: "text-bad", to: null } : null;
});
/** The chosen side has nothing yet. */
const firstTime = computed(() =>
  source.value === "youtube"
    ? { title: "No YouTube comments yet", text: `Comments on ${props.youtube?.channel}’s videos appear here within about 5 minutes.` }
    : source.value === "instagram"
      ? { title: "No Instagram comments yet", text: `Comments on @${props.instagram?.account} appear here within about 5 minutes.` }
      : { title: "No Facebook comments yet", text: "Comments on this Page’s posts appear here." },
);

const chips = computed(() => {
  const ts = ofSource.value;
  return props.kind === "message"
    ? [
        { key: "all" as const, label: "All", n: 0 },
        { key: "unread" as const, label: "Waiting", n: ts.filter(isWaiting).length },
        { key: "needs" as const, label: "Needs reply", n: ts.filter((t) => t.needsReply).length },
      ]
    : [
        // Beside the dropdown these two switch on and off.
        ...(sided.value ? [] : [{ key: "all" as const, label: "All", n: 0 }]),
        { key: "unanswered" as const, label: "Unanswered", n: ts.filter((t) => t.needsReply && !t.hidden).length },
        { key: "hidden" as const, label: "Hidden", n: ts.filter((t) => t.hidden).length },
      ];
});
const rows = computed(() => {
  const f = filter.value;
  const ts = ofSource.value;
  if (f === "unread") return ts.filter(isWaiting);
  if (f === "needs") return ts.filter((t) => t.needsReply);
  if (f === "unanswered") return ts.filter((t) => t.needsReply && !t.hidden);
  if (f === "hidden") return ts.filter((t) => t.hidden);
  return ts;
});
/** The filter found nothing. An Inbox with nothing in it at all is the page's own empty state, not this list's. */
const caughtUp = computed(() => ({ all: "", unread: "Nothing waiting", needs: "Every chat has a reply", unanswered: "Every comment has a reply", hidden: "" })[filter.value]);

const windowClosed = (t: InboxThread) => t.kind === "message" && t.needsReply && (!t.lastFanAt || props.now - Date.parse(t.lastFanAt) > 7 * 24 * 3600_000);
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <div class="flex items-center gap-2 px-4 py-3" :class="sided ? 'flex-wrap' : 'overflow-x-auto [scrollbar-width:none]'">
      <Dropdown v-if="sided" v-model="source" :options="sources" label="Comments from" sheet class="!h-8 max-md:!h-[44px]">
        <template #mark="{ value }"><SourceMark v-if="value !== 'all'" :source="value" /></template>
      </Dropdown>
      <div :role="sided ? 'group' : 'radiogroup'" aria-label="Filter" class="flex shrink-0 gap-2">
        <button
          v-for="c in chips"
          :key="c.key"
          type="button"
          :role="sided ? undefined : 'radio'"
          :aria-checked="sided ? undefined : filter === c.key"
          :aria-pressed="sided ? filter === c.key : undefined"
          class="flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-small font-medium max-md:h-[44px]"
          :class="filter === c.key ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-2 hover:border-line-strong hover:text-fg'"
          @click="pick(sided && filter === c.key ? 'all' : c.key)"
        >
          {{ c.label }}<span v-if="c.n" class="tnum text-cap font-normal text-fg-3">{{ c.n }}</span>
        </button>
      </div>
    </div>

    <ul v-if="loading && !threads.length" class="divide-y divide-line border-t border-line" aria-hidden="true">
      <li v-for="i in 5" :key="i" class="flex items-start gap-3 px-4 py-3">
        <span class="bone size-9 shrink-0 rounded-full" />
        <span class="flex min-w-0 flex-1 flex-col gap-2 pt-0.5"><span class="bone h-3.5 w-1/3" /><span class="bone h-3 w-4/5" /></span>
      </li>
    </ul>

    <!-- One line and one action -->
    <div v-else-if="blocked" class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 border-t border-line px-4 py-8 text-center">
      <p class="flex items-center gap-2 text-small" :class="{ 'text-bad': !blocked.to }" :role="blocked.to ? undefined : 'alert'"><Icon :name="blocked.icon" class="shrink-0" :class="blocked.tone" /> {{ blocked.text }}</p>
      <RouterLink v-if="blocked.to" :to="blocked.to" class="btn btn-secondary max-md:h-[44px]">{{ blocked.action }}</RouterLink>
      <button v-else type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="refreshing" @click="emit('retry')">{{ refreshing ? "Loading…" : blocked.action }}</button>
    </div>

    <ul v-else-if="rows.length" class="min-h-0 flex-1 divide-y divide-line overflow-y-auto border-t border-line [scrollbar-width:thin]">
      <li v-for="t in rows" :key="t.id" class="relative" :class="selectedId === t.id ? 'bg-raised' : 'hover:bg-raised/60'">
        <RouterLink
          :to="{ name: 'inbox-thread', params: { threadId: t.id } }"
          class="flex items-start gap-3 px-4 py-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent max-md:min-h-[64px]"
          :aria-current="selectedId === t.id ? 'page' : undefined"
        >
          <Avatar :name="personOf(t)" :src="t.personPicture" :size="36" />
          <span class="min-w-0 flex-1">
            <span class="flex items-baseline gap-2">
              <span v-if="sided" class="shrink-0 self-center"><SourceMark :source="t.source" /><span class="sr-only">{{ SOURCE_NAMES[t.source] }}</span></span>
              <span class="min-w-0 flex-1 truncate text-body" :class="t.unread ? 'font-semibold text-fg' : 'font-medium text-fg'">{{ personOf(t) }}</span>
              <span class="tnum shrink-0 text-cap text-fg-3">{{ listTime(t.lastActivityAt, new Date(now)) }}</span>
            </span>
            <span class="mt-0.5 flex items-center gap-2">
              <span class="min-w-0 flex-1 truncate text-small" :class="t.unread ? 'text-fg' : 'text-fg-2'">
                <template v-if="t.handedOverAt">Handed over: {{ t.handoverReason ?? "to the team" }}</template>
                <template v-else>
                  <span v-if="t.hasDraft" class="text-accent">Draft · </span>
                  <template v-if="t.kind === 'comment'">on “{{ postTitle(t.post?.message) }}”: </template>{{ t.snippet }}
                </template>
              </span>
              <span v-if="t.handedOverAt" class="size-2 shrink-0 rounded-full bg-warn"><span class="sr-only">Needs a person</span></span>
              <span v-else-if="t.handler === 'assistant'" class="shrink-0 text-fg-3"><Icon name="wand" :size="14" /><span class="sr-only">The assistant is replying</span></span>
              <span v-else-if="t.unread" class="size-2 shrink-0 rounded-full bg-alert"><span class="sr-only">Unread</span></span>
            </span>
            <span v-if="windowClosed(t)" class="mt-0.5 block text-cap text-warn">Reply window closed</span>
            <span v-else-if="t.hidden && filter !== 'hidden'" class="mt-0.5 block text-cap text-fg-3">Hidden</span>
          </span>
        </RouterLink>
      </li>
    </ul>

    <div v-else class="flex min-h-0 flex-1 flex-col justify-center border-t border-line">
      <EmptyState v-if="caughtUp" small graphic="done" :title="caughtUp" :text="`New ${kind === 'message' ? 'messages' : 'comments'} appear here as they arrive.`" />
      <EmptyState v-else-if="sided && source !== 'all' && filter === 'all'" small graphic="comments" :title="firstTime.title" :text="firstTime.text" />
      <EmptyState v-else-if="filter === 'hidden'" small graphic="no-match" title="No hidden comments">
        <button type="button" class="btn btn-secondary max-md:h-11" @click="pick('all')">Show all</button>
      </EmptyState>
    </div>
  </div>
</template>
