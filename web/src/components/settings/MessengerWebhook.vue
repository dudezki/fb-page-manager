<script setup lang="ts">
import { ref, watch } from "vue";
import { inboxApi, type WebhookSetup } from "../../lib/inboxApi";
import Icon from "../Icon.vue";

/**
 * Settings → a Page → Inbox webhook. Each Page can come from its own Meta app, so each has its own callback URL,
 * verify token and app secret. The secret is write-only: the app never shows it again.
 */
const props = defineProps<{ pageId: string; pageName: string }>();
const setup = ref<WebhookSetup | null>(null);
const error = ref<string | null>(null);
const secret = ref("");
const busy = ref<"save" | "remove" | "subscribe" | null>(null);
const msg = ref<{ ok: boolean; text: string } | null>(null);
const copied = ref<string | null>(null);

watch(
  () => props.pageId,
  async (id) => {
    setup.value = null;
    error.value = null;
    msg.value = null;
    secret.value = "";
    try {
      setup.value = await inboxApi.webhook(id);
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
  },
  { immediate: true },
);

async function copy(label: string, text: string) {
  await navigator.clipboard.writeText(text);
  copied.value = label;
  setTimeout(() => (copied.value = null), 1500);
}

async function run(kind: "save" | "remove" | "subscribe") {
  if (busy.value || !setup.value) return;
  busy.value = kind;
  msg.value = null;
  try {
    if (kind === "subscribe") {
      await inboxApi.subscribeWebhook(props.pageId);
      msg.value = { ok: true, text: `${props.pageName} now sends messages and comments to this app.` };
    } else {
      if (kind === "remove" && !confirm(`Remove the app secret for ${props.pageName}? Its webhook stops accepting calls until a secret is saved again.`)) return;
      const r = await inboxApi.setAppSecret(props.pageId, kind === "save" ? secret.value.trim() : null);
      setup.value = { ...setup.value, hasAppSecret: r.hasAppSecret };
      secret.value = "";
      msg.value = { ok: true, text: r.hasAppSecret ? "App secret saved." : "App secret removed." };
    }
  } catch (e) {
    msg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <section class="border-t border-line pt-8" aria-labelledby="webhook-h">
    <h2 id="webhook-h" class="text-section font-semibold">Inbox webhook</h2>
    <p class="mt-1 max-w-[68ch] text-small text-fg-3">
      Lets Facebook send this Page's new messages and comments as they arrive. Enter these in the Meta app this Page's token comes from (Webhooks → Page).
    </p>
    <p v-if="error" role="alert" class="mt-4 text-small text-bad">{{ error }}</p>
    <div v-else-if="!setup" class="mt-4 space-y-3" aria-hidden="true"><span class="bone block h-9 w-full rounded" /><span class="bone block h-9 w-full rounded" /></div>
    <div v-else class="mt-4 grid gap-4">
      <div v-for="row in [{ label: 'Callback URL', value: setup.callbackUrl }, { label: 'Verify token', value: setup.verifyToken }]" :key="row.label">
        <span class="label">{{ row.label }}</span>
        <div class="flex gap-2">
          <input :value="row.value" readonly class="field font-mono text-cap" :aria-label="row.label" @focus="($event.target as HTMLInputElement).select()" />
          <button type="button" class="btn btn-secondary shrink-0" @click="copy(row.label, row.value)">
            <Icon :name="copied === row.label ? 'check' : 'link'" /> {{ copied === row.label ? "Copied" : "Copy" }}
          </button>
        </div>
      </div>
      <label class="block">
        <span class="label">App secret</span>
        <div class="flex gap-2">
          <input
            v-model="secret"
            @keydown.enter.prevent="secret.trim() && run('save')"
            type="password"
            autocomplete="off"
            spellcheck="false"
            class="field font-mono"
            :placeholder="setup.hasAppSecret ? 'Saved · paste a new one to replace it' : 'From the Meta app: App settings → Basic'"
          />
          <button type="button" class="btn btn-secondary shrink-0" :disabled="!secret.trim() || !!busy" @click="run('save')">{{ busy === "save" ? "Saving…" : "Save" }}</button>
        </div>
        <span class="mt-1.5 block text-cap text-fg-3">Checks that each call really comes from Facebook. Stored encrypted and never shown again.</span>
      </label>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="btn btn-secondary" :disabled="!setup.hasAppSecret || !!busy" @click="run('subscribe')">
          {{ busy === "subscribe" ? "Subscribing…" : `Subscribe ${pageName}` }}
        </button>
        <button v-if="setup.hasAppSecret" type="button" class="btn btn-ghost hover:text-bad" :disabled="!!busy" @click="run('remove')">Remove app secret</button>
        <p v-if="msg" role="status" class="text-small" :class="msg.ok ? 'result-ok' : 'result-bad'">{{ msg.text }}</p>
      </div>
    </div>
  </section>
</template>
