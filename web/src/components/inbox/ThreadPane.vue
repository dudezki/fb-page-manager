<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { AssistantState } from "../../lib/automationApi";
import { canTranslate, inboxApi, isStandIn, personOf, SOURCE_NAMES, type InboxItem, type ThreadDetail } from "../../lib/inboxApi";
import { useTranslations } from "../../composables/useTranslations";
import { useAiReady } from "../../lib/aiReady";
import AiStatus from "../AiStatus.vue";
import Avatar from "../Avatar.vue";
import Icon from "../Icon.vue";
import SourceMark from "./SourceMark.vue";
import CommentNotice from "./CommentNotice.vue";
import Attachments from "./Attachments.vue";
import ReplyComposer from "./ReplyComposer.vue";
import TranslateButton from "./TranslateButton.vue";
import TranslatedText from "./TranslatedText.vue";
import { ago } from "../../format";
import { dayLabel, postTitle, shortDate, stamp, windowLeft } from "./time";

/** One conversation: a header, the messages or comment thread, and the reply box. */
const props = defineProps<{ detail: ThreadDetail; pageName: string; now: number; personButton: boolean; assistant?: AssistantState | null }>();
const emit = defineEmits<{ updated: [ThreadDetail]; draft: [boolean]; person: [] }>();

const thread = computed(() => props.detail.thread);
const isMessage = computed(() => thread.value.kind === "message");
const source = computed(() => thread.value.source);
/** Instagram takes no reply under a hidden comment: unhiding comes first (Figma 104 B). */
const hiddenFirst = computed(() => (source.value === "instagram" && thread.value.hidden ? (props.detail.items.find((i) => i.fbId === thread.value.fbId) ?? null) : null));
const name = computed(() => personOf(thread.value));
const first = computed(() => name.value.split(/\s+/)[0]!);

/** Time left to reply, counted down from the last fan message (messages only). */
const windowMs = computed(() => {
  if (!isMessage.value) return null;
  const last = thread.value.lastFanAt ? Date.parse(thread.value.lastFanAt) : 0;
  return Math.max(0, last + 24 * 3600_000 - props.now);
});
/** After 24 hours a person may still reply for 7 days (Meta's human agent tag); after that only in Facebook. */
const agentMs = computed(() => {
  if (!isMessage.value) return null;
  const last = thread.value.lastFanAt ? Date.parse(thread.value.lastFanAt) : 0;
  return Math.max(0, last + 7 * 24 * 3600_000 - props.now);
});
const mode = computed<"open" | "agent" | "closed" | null>(() =>
  !isMessage.value ? null : windowMs.value ? "open" : agentMs.value ? "agent" : "closed",
);
/** YouTube's link opens the video at this comment. */
const postUrl = computed(() => (thread.value.source === "youtube" ? (thread.value.permalink ?? thread.value.post?.permalink) : (thread.value.post?.permalink ?? thread.value.permalink)) ?? null);

/** Messages grouped under day labels. */
const days = computed(() => {
  const out: { label: string; items: InboxItem[] }[] = [];
  for (const i of props.detail.items) {
    const label = dayLabel(i.createdAt, new Date(props.now));
    if (out.at(-1)?.label === label) out.at(-1)!.items.push(i);
    else out.push({ label, items: [i] });
  }
  return out;
});
/** With the media shown, "Sent a photo" and the like are left out. */
const showText = (i: InboxItem) => !isStandIn(i);
// The person's picture on their own messages. In a comment thread, other people's replies keep their initials.
const personPictureFor = (i: InboxItem) =>
  !i.fromPage && (isMessage.value || !i.senderName || i.senderName === thread.value.personName) ? thread.value.personPicture : null;
const pageMeta = (i: InboxItem) => (i.automated ? "Assistant" : i.sentByName ? `Sent by ${i.sentByName}` : props.pageName);

// ---- The assistant's part (Figma 53): who answers here, and passing the chat between it and a person ----
const byAssistant = computed(() => isMessage.value && thread.value.handler === "assistant");
const canGiveBack = computed(() => isMessage.value && thread.value.handler === "person" && props.assistant?.mode === "on" && !props.assistant.paused);
const passing = ref(false);
const passError = ref<string | null>(null);
async function pass(to: "person" | "assistant") {
  passing.value = true;
  passError.value = null;
  try {
    const { thread: t } = await (to === "person" ? inboxApi.takeOver(thread.value.id) : inboxApi.giveBack(thread.value.id));
    emit("updated", { ...props.detail, thread: t });
  } catch (e) {
    passError.value = e instanceof Error ? e.message : String(e);
  } finally {
    passing.value = false;
  }
}

// Comment actions
const busy = ref<string | null>(null);
const actionError = ref<string | null>(null);
async function act(i: InboxItem, kind: "like" | "hide" | "unhide") {
  busy.value = i.id;
  actionError.value = null;
  try {
    emit("updated", kind === "like" ? await inboxApi.like(i.id) : await inboxApi.hide(i.id, kind === "hide"));
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

// ---- Translating a message a person wrote (its own words only; the Page's AI must have a key) ------------
const aiReady = useAiReady("text", () => thread.value.pageId);
const translations = useTranslations(() => thread.value.id);
const canRead = (i: InboxItem) => aiReady.value && canTranslate(i);
const jobOf = (i: InboxItem) => translations.of(i.id);
const shown = (i: InboxItem) => (jobOf(i)?.open ? jobOf(i)!.result : null);
const translating = (i: InboxItem) => jobOf(i)?.state === "working";
/** Said beside the time, where it moves nothing. */
const translateNote = (i: InboxItem) => {
  const j = jobOf(i);
  return j?.state === "stopped" ? " · Stopped, the provider may still charge" : j?.result?.same ? " · Already in English" : "";
};
async function translate(i: InboxItem) {
  if (!(await translations.press(i.id)) || !pinned) return;
  await nextTick(); // at the newest message, what opened under it stays above the reply box
  toBottom();
}

// Open at the newest message, and stay there while photos load above it (they grow the list after the first
// scroll). Scrolling up to read older messages stops the pinning until you're back near the bottom.
const scroller = ref<HTMLElement | null>(null);
let pinned = true;
const toBottom = () => {
  if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight;
};
function onScroll() {
  const el = scroller.value;
  if (el) pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
}
function onMediaLoad() {
  if (pinned) toBottom();
}
watch(
  () => thread.value.id,
  () => (pinned = true),
);

// The floating reply box: the list leaves room for it (less the clear band on top, so the newest message sits
// just above the box), and the fade turns solid at the middle of the box.
const FADE_BAND = 40;
const dock = ref<HTMLElement | null>(null);
const listPad = ref(16);
const solidAt = ref(0);
function measureDock() {
  const d = dock.value;
  if (!d) return;
  const box = d.querySelector<HTMLElement>("[data-reply-box]");
  const top = d.getBoundingClientRect().top;
  if (box) {
    const r = box.getBoundingClientRect();
    solidAt.value = Math.round(r.top - top + r.height / 2);
  }
  listPad.value = Math.max(16, d.offsetHeight - FADE_BAND);
  // The box or the pane changing size would otherwise leave the newest message tucked under the box.
  if (pinned) nextTick(toBottom);
}
let ro: ResizeObserver | null = null;
onMounted(() => {
  ro = new ResizeObserver(measureDock);
  if (dock.value) ro.observe(dock.value);
  if (scroller.value) ro.observe(scroller.value);
  measureDock();
});
onBeforeUnmount(() => ro?.disconnect());
watch(
  () => thread.value.id,
  () => nextTick(measureDock),
);
watch(
  () => [thread.value.id, props.detail.items.length],
  async () => {
    await nextTick();
    if (pinned) toBottom();
  },
  { immediate: true },
);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <header class="flex min-h-14 items-center gap-3 border-b border-line px-4 md:px-6">
      <RouterLink :to="{ name: 'inbox', query: { kind: thread.kind } }" class="-ml-2 grid size-[44px] shrink-0 place-items-center rounded text-fg-2 hover:text-fg md:hidden" aria-label="Back to Inbox">
        <Icon name="chevron-left" :size="20" />
      </RouterLink>
      <template v-if="isMessage">
        <button v-if="personButton" type="button" class="min-w-0 truncate text-left text-section font-semibold hover:text-accent max-md:min-h-11" @click="emit('person')">
          {{ name }}
        </button>
        <h2 v-else class="min-w-0 truncate text-section font-semibold">{{ name }}</h2>
        <span v-if="windowMs" class="ml-auto flex shrink-0 items-center gap-1.5 text-cap text-fg-2"><Icon name="clock" :size="14" /> Reply window: {{ windowLeft(windowMs) }}</span>
      </template>
      <template v-else>
        <span v-if="source !== 'facebook'" class="shrink-0"><SourceMark :source="source" /></span>
        <h2 class="min-w-0 truncate text-section font-semibold">
          Comment on “{{ postTitle(thread.post?.message) }}”<template v-if="thread.post?.createdAt"> · {{ shortDate(thread.post.createdAt) }}</template>
        </h2>
        <a v-if="postUrl" :href="postUrl" target="_blank" rel="noopener" class="ml-auto flex shrink-0 items-center justify-center gap-1 text-cap text-fg-2 hover:text-fg max-md:-mr-3 max-md:min-h-[44px] max-md:min-w-[44px]"
          ><span class="max-sm:sr-only">{{ source === "facebook" ? "View post on Facebook" : `View on ${SOURCE_NAMES[source]}` }}</span> <Icon name="arrow-up-right" :size="14"
        /></a>
      </template>
    </header>

    <p v-if="thread.handedOverAt" class="flex items-start gap-2 bg-warn-soft px-4 py-2 text-small text-warn md:px-6">
      <Icon name="alert" class="mt-0.5" /><span>Handed over: {{ thread.handoverReason ?? "to the team" }}.{{ detail.notes.trim() ? " The details are in the notes." : "" }}</span>
    </p>
    <div class="relative flex min-h-0 flex-1 flex-col">
    <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto px-4 pt-4 [scrollbar-width:thin] md:px-6" :style="{ paddingBottom: `${listPad}px` }" @scroll.passive="onScroll" @load.capture="onMediaLoad">
      <!-- Messenger: fan left, Page right. -->
      <template v-if="isMessage">
        <section v-for="d in days" :key="d.label" class="mb-6 flex flex-col gap-3">
          <h3 class="text-cap text-fg-3">{{ d.label }}</h3>
          <template v-for="i in d.items" :key="i.id">
          <CommentNotice v-if="detail.comments?.[i.id]" :comment="detail.comments[i.id]!" :first="first" :at="stamp(i.createdAt)" />
          <div v-else class="group/msg flex flex-col" :class="i.fromPage ? 'items-end' : 'items-start'">
            <Attachments v-if="i.attachments.length" :items="i.attachments" :align="i.fromPage ? 'end' : 'start'" :class="{ 'mb-1': showText(i) }" />
            <div v-if="showText(i)" class="flex w-full items-start gap-1" :class="{ 'justify-end': i.fromPage }">
              <div class="max-w-[min(75%,560px)] rounded-lg px-3 py-2 text-body" :class="i.fromPage ? 'bg-accent-soft text-fg' : 'bg-raised text-fg'">
                <p class="break-words whitespace-pre-line">{{ i.text }}</p>
                <TranslatedText v-if="shown(i)" :result="shown(i)!" />
              </div>
              <TranslateButton v-if="canRead(i)" :job="jobOf(i)" @press="translate(i)" />
            </div>
            <p v-if="jobOf(i)?.state === 'failed'" role="alert" class="mt-1 text-cap text-bad">{{ jobOf(i)!.error }}</p>
            <AiStatus v-if="translating(i)" state="working" :steps="['Translating…']" :started-at="jobOf(i)!.startedAt" class="-mb-1" />
            <span v-else class="mt-1 flex items-center gap-1 text-cap text-fg-3"><Icon v-if="i.automated" name="wand" :size="12" />{{ i.fromPage ? pageMeta(i) : first }} · {{ stamp(i.createdAt) }}{{ translateNote(i) }}</span>
          </div>
          </template>
        </section>
        <p v-if="!detail.items.length" class="text-small text-fg-3">No messages yet.</p>
      </template>

      <!-- Comments: the post, the top-level comment, then its replies. -->
      <template v-else>
        <div v-if="thread.post" class="mb-5 flex items-center gap-3">
          <img v-if="thread.post.picture" :src="thread.post.picture" alt="" class="size-14 shrink-0 rounded bg-raised object-cover" />
          <p class="min-w-0">
            <span class="line-clamp-1 text-body">{{ thread.post.message || (source === 'youtube' ? "Video" : "Post without text") }}</span>
            <span v-if="thread.post.createdAt" class="text-cap text-fg-3">Posted {{ shortDate(thread.post.createdAt) }}</span>
          </p>
        </div>
        <ul class="flex flex-col gap-4">
          <li v-for="(i, n) in detail.items" :key="i.id" class="group/msg flex gap-3" :class="{ 'ml-11': n > 0, 'opacity-60': i.hidden }">
            <Avatar :name="i.fromPage ? pageName : i.senderName || name" :src="personPictureFor(i)" :size="32" />
            <div class="min-w-0">
              <div class="flex items-start gap-1">
              <div class="min-w-0 rounded-lg bg-raised px-3 py-2">
                <p class="text-small font-medium [overflow-wrap:anywhere]">
                  <button v-if="personButton && n === 0 && !i.fromPage" type="button" class="text-left hover:text-accent" @click="emit('person')">{{ i.senderName || name }}</button
                  ><template v-else>{{ i.fromPage ? pageName : i.senderName || name }}</template><span v-if="i.hidden && source !== 'instagram'" class="ml-2 font-normal text-fg-3">Hidden</span>
                </p>
                <p v-if="i.text" class="text-body break-words whitespace-pre-line">{{ i.text }}</p>
                <TranslatedText v-if="shown(i)" :result="shown(i)!" />
              </div>
              <TranslateButton v-if="canRead(i)" :job="jobOf(i)" @press="translate(i)" />
              </div>
              <Attachments v-if="i.attachments.length" :items="i.attachments" class="mt-1.5 max-w-full" />
              <p v-if="jobOf(i)?.state === 'failed'" role="alert" class="mt-1 text-cap text-bad">{{ jobOf(i)!.error }}</p>
              <p class="mt-1 flex flex-wrap items-center gap-x-1 text-cap text-fg-3">
                <AiStatus v-if="translating(i)" state="working" :steps="['Translating…']" :started-at="jobOf(i)!.startedAt" class="-my-1" />
                <span v-else>{{ i.fromPage && i.sentByName ? `Sent by ${i.sentByName} · ` : "" }}{{ ago(i.createdAt) }}{{ translateNote(i) }}</span>
                <!-- Liking is Facebook's alone, hiding also Instagram's; a YouTube comment is answered or left. -->
                <template v-if="!i.fromPage && source !== 'youtube'">
                  <span aria-hidden="true">·</span>
                  <template v-if="source === 'facebook'">
                    <span v-if="i.liked" class="text-accent">Liked</span>
                    <button v-else type="button" class="hover:text-fg max-md:min-h-11" :disabled="busy === i.id" @click="act(i, 'like')">Like</button>
                    <span aria-hidden="true">·</span>
                  </template>
                  <template v-else-if="i.hidden">Hidden <span aria-hidden="true">·</span></template>
                  <button type="button" class="hover:text-fg max-md:min-h-[44px] max-md:min-w-[44px]" :disabled="busy === i.id" @click="act(i, i.hidden ? 'unhide' : 'hide')">
                    {{ i.hidden ? "Unhide" : "Hide" }}
                  </button>
                </template>
              </p>
            </div>
          </li>
        </ul>
        <p v-if="source === 'facebook'" class="mt-4 text-cap text-fg-3">Hiding keeps a comment visible only to its writer and their friends, and can be undone.</p>
        <p v-if="actionError" role="alert" class="mt-2 text-small text-bad">{{ actionError }}</p>
      </template>
    </div>

    <!-- The reply box floats over the chat: messages scroll behind it, fading out by the middle of the box. -->
    <div ref="dock" class="pointer-events-none absolute inset-x-0 bottom-0" :style="{ background: `linear-gradient(to bottom, transparent, var(--color-app) ${solidAt}px)` }">
    <!-- After 24 hours: a person may still reply for 7 days; after that the reply is drafted here and sent in Facebook. -->
    <p v-if="mode === 'agent' || mode === 'closed'" class="flex items-start gap-2 px-4 pt-12 text-small text-warn md:px-6">
      <Icon name="clock" class="mt-0.5 shrink-0" />
      <span v-if="thread.lastFanAt">{{ first }} last wrote {{ ago(thread.lastFanAt) }}. Facebook only lets this app reply within 24 hours, so send it from Facebook.</span>
      <span v-else>Facebook doesn't let the Page message first. Draft here and send it from Facebook.</span>
    </p>
    <div v-if="byAssistant" data-reply-box class="pointer-events-auto mt-12 flex items-center gap-3 border-t border-line bg-surface px-4 py-3 pb-[calc(12px+env(safe-area-inset-bottom))] md:px-6">
      <Icon name="wand" class="text-accent" />
      <p class="min-w-0 flex-1 text-small" :class="passError ? 'text-bad' : 'text-fg-2'" :role="passError ? 'alert' : undefined">{{ passError ?? "The assistant is replying here." }}</p>
      <button type="button" class="btn btn-secondary max-md:min-h-11" :disabled="passing" @click="pass('person')">Take over</button>
    </div>
    <div v-else-if="hiddenFirst" class="px-4 pt-12 pb-[calc(12px+env(safe-area-inset-bottom))] md:px-6">
      <div data-reply-box class="pointer-events-auto flex items-center gap-3 rounded-lg border border-line-strong bg-surface p-2 pl-3">
      <p class="min-w-0 flex-1 text-small text-fg-2">Unhide this comment to reply to it.</p>
      <button type="button" class="btn btn-secondary max-md:min-h-[44px]" :disabled="busy === hiddenFirst.id" @click="act(hiddenFirst, 'unhide')">Unhide</button>
      </div>
    </div>
    <ReplyComposer v-else :key="thread.id" :class="{ 'pt-3!': mode === 'agent' || mode === 'closed' }" :detail="detail" :page-name="pageName" :mode="mode" :testing="assistant?.mode === 'test'" @sent="emit('updated', $event)" @draft="emit('draft', $event)">
      <button v-if="canGiveBack" type="button" class="self-start text-small font-medium text-accent hover:underline max-md:min-h-11" :disabled="passing" @click="pass('assistant')">Give back to the assistant</button>
      <p v-if="passError" role="alert" class="text-small text-bad">{{ passError }}</p>
    </ReplyComposer>
    </div>
    </div>
  </div>
</template>
