<script setup lang="ts">
import { computed } from "vue";
import { clockOrDay, describe, modelName, replyCost, type Graph, type RunView } from "../../lib/automationApi";
import { REPLY_TITLE, replyId, replyStatus, SENDING, type ReplyStatus } from "../../lib/replyCards";
import type { PanelStep, Trace } from "../../lib/runPlayer";
import { useAppStore } from "../../stores/app";
import Icon from "../Icon.vue";
import WorkflowCanvas from "./asyncCanvas";

/** A run on its workflow (Figma 57): the path it takes on the canvas, and what happened at each step beside it. */
const props = defineProps<{ pageId: string; modelOf: (id: string) => string; makerOf: (id: string) => string; graph: Graph | null; run: RunView | null; trace: Trace | null; panel: PanelStep[]; done: boolean }>();
const app = useAppStore(); // the Inbox opens on the selected Page, so the link selects this one first

/** What became of the reply, on the card at the end of its path (Figma 60). */
const reply = computed(() => {
  const [r, t] = [props.run, props.trace];
  if (!props.graph || !r || !t) return null;
  return replyStatus(props.graph, r, { done: props.done, sending: !r.finished && r.stepId === SENDING && !t.current, sentAt: r.finishedAt ? clockOrDay(r.finishedAt) : "" });
});
/** A reply that was stopped is marked on its own card, not on the step that wrote it. */
const stoppedReply = computed(() => reply.value?.state === "held" || reply.value?.state === "failed");
const drawn = computed(() => props.trace && { ...props.trace, stopped: stoppedReply.value ? null : props.trace.stopped, reply: reply.value });

type Tone = PanelStep["tone"] | "draft";
const TONE: Record<ReplyStatus["state"], Tone> = { sending: "now", sent: "ok", draft: "draft", held: "warn", failed: "bad" };
/** Steps carry the names on their cards; the log's own are for runs without a workflow copy. */
const steps = computed(() => {
  const list = props.panel.map((p): { id: string; title: string; detail: string; time: string; tone: Tone } => {
    const n = props.graph?.nodes.find((x) => x.id === p.id);
    return { ...p, title: n ? describe(n, props).title : p.title, tone: stoppedReply.value && p.tone !== "now" ? "ok" : p.tone };
  });
  return reply.value ? [...list, { id: replyId(reply.value.after), title: REPLY_TITLE, detail: reply.value.text, time: "", tone: TONE[reply.value.state] }] : list;
});
const COLOR: Record<Tone, string> = { ok: "text-ok", now: "text-accent", warn: "text-warn", bad: "text-bad", draft: "text-fg-2" };
const MARK = { ok: "check", warn: "alert", bad: "alert", draft: "minus" } as const;
/** A chat like this stays quiet until it is given back. */
const LEFT_ALONE = ["a person is in this chat", "they asked to stop"];
/** How it ended, unless it simply replied. */
const ending = computed(() => {
  const r = props.run;
  if (!r || !props.done) return null;
  if (r.outcome === "not_sent") return { text: `Not sent: ${r.reason}`, tone: "text-warn" };
  if (r.outcome === "failed") return { text: `Failed: ${r.reason}`, tone: "text-bad" };
  if (r.outcome === "skipped") return { text: `Not answered: ${r.reason}.${LEFT_ALONE.includes(r.reason ?? "") ? " To let the assistant answer again, open the chat and give it back." : ""}`, tone: "text-warn" };
  return r.outcome === "handover" ? { text: `${r.mode === "test" ? "Would hand over" : "Handed over"}: ${r.reason ?? "to the team"}`, tone: "text-warn" } : null;
});
const facts = computed(() => {
  const r = props.run;
  if (!r?.provider) return "";
  const ms = r.path.reduce((n, p) => n + (p.kind === "trigger" ? 0 : (p.ms ?? 0)), 0);
  return [r.mode === "test" ? "Test" : "", modelName(r.provider), replyCost(r.costUsd), ms ? `${Math.max(1, Math.round(ms / 1000))} s` : ""].filter(Boolean).join(" · ");
});
const spoken = computed(() => ending.value?.text ?? (props.done ? "Done" : [steps.value.at(-1)?.title, steps.value.at(-1)?.detail].filter(Boolean).join(": ")));
</script>

<template>
  <div class="flex min-h-0 flex-1">
    <WorkflowCanvas v-if="graph" :model-value="graph" :selected="null" :model-of="modelOf" :maker-of="makerOf" :problems="[]" :trace="drawn" preview />
    <div v-else class="min-w-0 flex-1"><slot name="no-graph" /></div>

    <aside aria-label="This message" class="relative flex w-[336px] shrink-0 flex-col overflow-y-auto border-l border-line-strong bg-raised px-[18px] py-4">
      <template v-if="run">
        <p class="flex items-baseline gap-3">
          <span class="min-w-0 flex-1 truncate text-body font-semibold text-fg">{{ run.who }}</span>
          <RouterLink :to="{ name: 'inbox-thread', params: { threadId: run.threadId } }" class="shrink-0 text-small font-medium text-accent hover:underline" @click="app.selectPage(pageId)">Open the chat</RouterLink>
        </p>
        <p v-if="run.message" class="mt-3.5 rounded-lg bg-hover px-3 py-2.5 text-small whitespace-pre-line text-fg wrap-anywhere">{{ run.message }}</p>
        <ol class="mt-4 space-y-3.5">
          <li v-for="s in steps" :key="s.id" class="fade-in grid grid-cols-[14px_minmax(0,1fr)_auto] gap-x-3" :aria-current="s.tone === 'now' ? 'step' : undefined">
            <span class="grid h-5 place-items-center" :class="COLOR[s.tone]">
              <span v-if="s.tone === 'now'" class="size-2.5 rounded-full bg-accent" /><Icon v-else :name="MARK[s.tone]" :size="14" />
            </span>
            <span class="text-small font-medium text-fg wrap-anywhere">{{ s.title }}</span>
            <span class="tnum text-cap leading-5 text-fg-2">{{ s.time }}</span>
            <span v-if="s.detail" class="col-start-2 text-cap wrap-anywhere" :class="s.tone === 'ok' ? 'text-fg-2' : COLOR[s.tone]">{{ s.detail }}</span>
          </li>
        </ol>
        <template v-if="done">
          <p v-if="ending" class="mt-4 text-small wrap-anywhere" :class="ending.tone">{{ ending.text }}</p>
          <p v-if="run.reply && run.mode === 'test' && !ending?.text.startsWith('Not sent')" class="mt-4 text-small text-fg-2">Test reply, not sent to them:</p>
          <p v-if="run.reply" class="fade-in mt-2 rounded-lg bg-accent-soft px-3 py-2.5 text-small whitespace-pre-line text-fg wrap-anywhere">{{ run.reply }}</p>
          <p v-if="facts" class="tnum mt-3 text-cap text-fg-2">{{ facts }}</p>
        </template>
        <p class="sr-only" role="status">{{ spoken }}</p>
      </template>
      <slot name="aside" />
    </aside>
  </div>
</template>
