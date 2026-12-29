<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useRouter } from "vue-router";
import { ago } from "../../format";
import { ApiError } from "../../api";
import { aiIntegrationsApi, askOf, clockDay, comparesPictures, firstName, lookAt, picturesOf, platformOf, resultLink, wordsOf, type Action, type LoggedAction } from "../../lib/aiIntegrations";
import { useAppStore } from "../../stores/app";
import Icon from "../Icon.vue";

/**
 * Something an AI app prepared that waits for a yes (Figma 83, A and E). One line on larger screens; pressing it opens
 * the whole text and pictures, or for a message the chat above the reply (Figma 84). Phones always show everything. Once answered, the buttons give way to what came of it.
 */
const props = defineProps<{ action: LoggedAction; primary: boolean; /** Starts open: the only thing on the screen. */ open?: boolean }>();
const emit = defineEmits<{ settled: [action: Action]; stale: [] }>();
const store = useAppStore();
const router = useRouter();

const query = matchMedia("(max-width: 767px)");
const phone = ref(query.matches);
const onSize = () => (phone.value = query.matches);
query.addEventListener("change", onSize);
onBeforeUnmount(() => query.removeEventListener("change", onSize));

const isReply = computed(() => props.action.tool === "send_message");
/** A reply is judged with the message it answers, so the first one starts open. */
const opened = ref(props.open || (props.primary && isReply.value));
const whole = computed(() => phone.value || opened.value);
const ask = computed(() => askOf(props.action));
const pictures = computed(() => picturesOf(props.action));
/** Two pictures to compare: the one there now, then the new one. */
const compared = computed(() => comparesPictures(props.action) && pictures.value.length === 2);
const words = computed(() => wordsOf(props.action, true));
function altOf(i: number) {
  if (compared.value) return whole.value && i === 0 ? "The picture that is there now" : "The new picture";
  if (comparesPictures(props.action)) return "The new picture";
  if (pictures.value.length > 1) return `Photo ${i + 1} of ${pictures.value.length}`;
  return ["publish_photo", "schedule_post", "instagram_publish_photo"].includes(props.action.tool) ? "The photo" : ["instagram_publish_reel", "instagram_publish_upload"].includes(props.action.tool) ? "The cover" : "The thumbnail";
}

const missing = ref<number[]>([]);

// ---- A message ----
const chat = computed(() => props.action.chat ?? null);
const first = computed(() => firstName(props.action.input.person ?? "Messenger user"));
const First = computed(() => first.value.charAt(0).toUpperCase() + first.value.slice(1));
const tooLate = computed(() => isReply.value && props.action.status === "waiting" && !chat.value?.replyUntil);
const said = (m: { text: string; attached?: string[] }) => [...(m.attached ?? []), m.text].filter(Boolean).join("\n");
const from = computed(() => `${props.action.app}, ${ago(props.action.createdAt)}`);
const until = computed(() => (chat.value?.replyUntil ? `Facebook delivers it until ${clockDay(chat.value.replyUntil)}` : ""));
/** What the person should know before or after sending, with the way to the chat. */
const notice = computed(() => {
  if (!isReply.value) return null;
  if (props.action.status === "unknown") return { text: `Facebook didn’t answer, so ${first.value} may have this reply. It is never sent twice by itself.`, link: "Look at the chat" };
  if (props.action.status !== "waiting") return null;
  if (!chat.value) return { text: "This chat is no longer in the Inbox, so the reply can’t be sent.", link: null };
  if (tooLate.value) return { text: `${First.value} last wrote more than 24 hours ago, so Facebook won’t deliver this reply. It can go out once ${first.value} writes again.`, link: "Open the chat" };
  const last = chat.value.messages.at(-1);
  const words = last ? `“${said(last).replace(/\s+/g, " ").slice(0, 140)}”` : "";
  if (chat.value.since === "wrote") return { text: `${First.value} wrote again: ${words} Read it before you send the reply.`, link: "Read the chat" };
  if (chat.value.since === "answered") return { text: `${First.value} already got an answer: ${words} Read it before you send the reply.`, link: "Read the chat" };
  if (chat.value.assistant) return { text: `Your assistant is in this chat. Sending this reply hands the chat to you, and the assistant stops answering ${first.value}.`, link: "Open the chat" };
  return null;
});
function openChat(id = props.action.input.chat_id) {
  if (!id) return;
  if (props.action.pageId) store.selectPage(props.action.pageId); // the Inbox shows one Page at a time
  void router.push({ name: "inbox-thread", params: { threadId: id } });
}

const busy = ref<"yes" | "no" | "edit" | null>(null);
const error = ref<string | null>(null);
async function answer(yes: boolean) {
  if (yes && isReply.value && !whole.value) {
    opened.value = true; // the chat is read before anything goes to a person
    return;
  }
  if (busy.value) return;
  busy.value = yes ? "yes" : "no";
  error.value = null;
  try {
    if (yes) emit("settled", await aiIntegrationsApi.approve(props.action.id, chat.value?.seen));
    else {
      await aiIntegrationsApi.decline(props.action.id);
      emit("settled", { ...props.action, status: "declined" });
    }
  } catch (e) {
    failed(e);
  } finally {
    busy.value = null;
  }
}
function failed(e: unknown) {
  error.value = e instanceof Error ? e.message : String(e);
  if (e instanceof ApiError && e.status === 409) emit("stale"); // something changed meanwhile: show it
}
async function edit() {
  if (busy.value) return;
  busy.value = "edit";
  error.value = null;
  try {
    openChat((await aiIntegrationsApi.edit(props.action.id)).threadId);
  } catch (e) {
    failed(e);
  } finally {
    busy.value = null;
  }
}

const link = computed(() => resultLink(props.action));
const uploading = computed(() => ["youtube_publish_video", "youtube_retry_upload", "instagram_publish_reel", "instagram_publish_upload", "instagram_publish_photo", "instagram_retry_post"].includes(props.action.tool));
const outcome = computed(() => {
  switch (props.action.status) {
    case "done":
      return { tone: "result-ok", text: isReply.value ? "Sent" : props.action.input.scheduled_for ? "Scheduled" : ["youtube_cancel_upload", "instagram_cancel_post"].includes(props.action.tool) ? "Stopped" : ask.value.danger ? "Deleted" : uploading.value ? `On its way to ${platformOf(props.action)}` : "Done" };
    case "running":
      return { tone: "text-fg-2", text: `${platformOf(props.action)} is still working on it` };
    case "unknown":
      return { tone: "text-warn", text: isReply.value ? "May have gone through" : `May have gone through. ${lookAt(props.action).label}.` };
    case "declined":
      return { tone: "text-fg-2", text: "Declined" };
    default:
      return { tone: "result-bad", text: props.action.error ?? "It didn't go through." };
  }
});
</script>

<template>
  <li class="flex flex-wrap gap-x-4 gap-y-3 border-b border-line px-4 py-3 max-md:flex-col max-md:px-0 max-md:py-5 lg:px-6" :class="whole ? 'items-start' : 'items-center'">
    <component
      :is="phone ? 'div' : 'button'"
      :type="phone ? undefined : 'button'"
      :aria-expanded="phone ? undefined : opened"
      class="flex min-w-0 flex-1 basis-[260px] gap-4 rounded-sm text-left max-md:w-full max-md:basis-auto"
      :class="whole ? 'flex-col items-start' : 'items-center'"
      @click="phone || (opened = !opened)"
    >
      <span v-if="pictures.length" class="shrink-0" :class="whole ? (compared ? 'grid w-full grid-cols-2 gap-4 md:max-w-[640px]' : 'grid w-full gap-2 md:max-w-[360px]') : ''">
        <span v-for="(n, i) in whole ? pictures : compared ? pictures.slice(-1) : pictures.slice(0, 1)" :key="n" class="block min-w-0">
          <span v-if="whole && compared" class="mb-1 block text-small text-fg-3">{{ i === 0 ? "Now" : "New" }}</span>
          <img
            v-if="!missing.includes(n)"
            :src="aiIntegrationsApi.picture(action.id, n)"
            :alt="altOf(i)"
            class="rounded-md bg-raised"
            :class="whole ? 'max-h-[70dvh] min-h-[120px] w-full object-contain' : 'size-11 object-cover'"
            @error="missing.push(n)"
          />
          <span v-else class="flex items-center justify-center gap-2 rounded-md bg-raised text-small text-fg-2" :class="whole ? 'min-h-[120px] w-full' : 'size-11'"
            ><Icon name="alert" :size="16" class="text-warn" /><span :class="{ 'sr-only': !whole }">This photo can't be shown</span></span
          >
        </span>
      </span>
      <span class="min-w-0" :class="whole ? 'w-full max-w-[65ch]' : 'flex-1'">
        <span class="tnum block text-body font-medium text-fg max-md:text-[17px] max-md:leading-[22px]" :class="{ truncate: !whole }">{{ ask.title }}</span>
        <template v-if="whole && isReply">
          <span class="mt-0.5 block text-small text-fg-3 max-md:hidden">{{ [from, until].filter(Boolean).join("  ·  ") }}</span>
          <span class="mt-3 flex flex-col gap-3">
            <span v-for="(m, i) in chat?.messages ?? []" :key="i" class="flex flex-col" :class="m.fromPage ? 'items-end' : 'items-start'">
              <span class="tnum mb-1 text-small text-fg-3">{{ m.fromPage ? action.pageName : chat!.person }}, {{ clockDay(m.at) }}</span>
              <span class="max-w-[85%] rounded-lg bg-raised px-3 py-2 text-body wrap-anywhere whitespace-pre-line text-fg">{{ said(m) }}</span>
            </span>
            <span class="flex flex-col items-end">
              <span class="mb-1 text-small text-fg-3">The reply</span>
              <span class="max-w-[85%] rounded-lg bg-accent-soft px-3 py-2 text-body wrap-anywhere whitespace-pre-line text-fg">{{ action.input.message }}</span>
            </span>
          </span>
          <span class="mt-3 block text-small text-fg-3 md:hidden">From {{ from }}.{{ until && ` ${until}.` }}</span>
        </template>
        <template v-else-if="whole">
          <span v-if="words" class="mt-2 block text-body wrap-anywhere whitespace-pre-line text-fg-2 max-md:mt-3 max-md:text-[15px]">{{ words }}</span>
          <span v-for="c in action.input.changes ?? []" :key="c.label" class="mt-3 block max-md:text-[15px]">
            <span class="block text-body font-medium text-fg">{{ c.label }}</span>
            <span class="mt-1 grid grid-cols-2 gap-4 text-body">
              <span v-for="side in [{ name: 'Now', text: c.before }, { name: 'New', text: c.after }]" :key="side.name" class="min-w-0">
                <span class="block text-small text-fg-3">{{ side.name }}</span>
                <span class="block wrap-anywhere whitespace-pre-line" :class="!side.text ? 'text-fg-3' : side.name === 'New' ? 'text-fg' : 'text-fg-2'">{{ side.text || "Empty" }}</span>
              </span>
            </span>
          </span>
          <span class="mt-2 block text-small text-fg-3 max-md:mt-3">From {{ action.app }}, {{ ago(action.createdAt) }}</span>
        </template>
        <span v-else class="mt-0.5 flex text-small text-fg-3">
          <span class="truncate">{{ wordsOf(action) }}</span>
          <span class="shrink-0 whitespace-pre">  ·  {{ action.app }}, {{ ago(action.createdAt) }}</span>
        </span>
        <span v-if="error" role="alert" class="result-bad mt-1 block text-small">{{ error }}</span>
      </span>
    </component>

    <div v-if="action.status === 'waiting' && !tooLate" class="flex shrink-0 gap-3 max-md:order-last max-md:w-full max-md:flex-col-reverse">
      <button v-if="isReply" type="button" class="btn btn-ghost" :disabled="!!busy" :aria-busy="busy === 'edit'" @click="edit">Edit in Inbox</button>
      <button type="button" class="btn btn-ghost max-md:order-first" :disabled="!!busy" @click="answer(false)">{{ ask.no }}</button>
      <button
        type="button"
        class="btn"
        :class="ask.danger ? 'bg-bad-soft text-bad hover:brightness-125' : primary ? 'btn-primary' : 'btn-secondary'"
        :disabled="!!busy"
        :aria-busy="busy === 'yes'"
        @click="answer(true)"
      >
        <!-- The label keeps its room under the spinner, so the button doesn't change size. -->
        <span class="grid place-items-center"
          ><span class="col-start-1 row-start-1" :class="{ 'opacity-0': busy === 'yes' }">{{ isReply && !whole ? "Review" : ask.yes }}</span
          ><span v-if="busy === 'yes'" class="spinner col-start-1 row-start-1" aria-hidden="true"
        /></span>
      </button>
    </div>
    <p v-else-if="action.status !== 'waiting'" role="status" class="flex min-h-8 max-w-[360px] flex-wrap items-center gap-x-4 text-small max-md:max-w-none">
      <span :class="outcome.tone">{{ outcome.text }}</span>
      <button v-if="isReply && action.status === 'done'" type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="openChat()">Open in Inbox</button>
      <a v-if="link" :href="link" target="_blank" rel="noopener noreferrer" class="flex items-center gap-1 font-medium text-accent hover:underline max-md:min-h-11">Open on {{ platformOf(action) }} <Icon name="arrow-up-right" :size="14" /></a>
    </p>
    <p v-if="notice" class="flex basis-full flex-wrap items-start gap-x-2 gap-y-1 text-small text-fg-2 max-md:basis-auto">
      <Icon name="alert" :size="15" class="mt-0.5 text-warn" />
      <span class="min-w-0 flex-1 wrap-anywhere">{{ notice.text }} <button v-if="notice.link" type="button" class="font-medium whitespace-nowrap text-accent hover:underline max-md:block max-md:min-h-[44px]" @click="openChat()">{{ notice.link }}</button></span>
    </p>
  </li>
</template>
