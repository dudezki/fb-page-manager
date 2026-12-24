<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { api, ApiError, STOPPED, type AiKey, type AiProviderId } from "../../api";
import Modal from "../Modal.vue";

/**
 * Settings → Defaults → AI keys (Figma 70): one row per provider. A row opens in place to add or replace its key, which is
 * checked with the provider and saved only if it works. Keys are write-only: the app shows how a saved one ends.
 */
const keys = defineModel<AiKey[]>({ required: true });
const emit = defineEmits<{ changed: [provider: AiProviderId, aiProvider: AiProviderId] }>();

const PROVIDERS: Record<AiProviderId, { name: string; asks: string; runs: string; from: string; url: string; loses: string }> = {
  gateway: {
    name: "Vercel AI Gateway",
    asks: "Vercel",
    runs: "Captions, replies, photos and motion videos",
    from: "Get a key from Vercel",
    url: "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys",
    loses: "Photos, motion videos and Pages that write with it stop until you add another key. Pages with their own key keep working.",
  },
  anthropic: {
    name: "Claude",
    asks: "Anthropic",
    runs: "Captions and replies",
    from: "Get a key from the Claude Console",
    url: "https://platform.claude.com/settings/keys",
    loses: "Pages that write with Claude can’t use AI until you add another key.",
  },
  ollama: {
    name: "Ollama Cloud",
    asks: "Ollama",
    runs: "Captions and replies",
    from: "Get a key from Ollama",
    url: "https://ollama.com/settings/keys",
    loses: "Pages that write with Ollama can’t use AI until you add another key.",
  },
};

const root = ref<HTMLElement | null>(null);
const open = ref<AiProviderId | null>(null);
const text = ref("");
const checking = ref(false);
const problem = ref<string | null>(null);
/** Said once after a change, for screen readers; the row itself shows it. */
const said = ref("");
let ctl: AbortController | null = null;
onBeforeUnmount(() => ctl?.abort());

const focusRow = async (provider: AiProviderId, what: "input" | "button") => {
  await nextTick();
  root.value?.querySelector<HTMLElement>(`[data-row="${provider}"] ${what}`)?.focus();
};
function openRow(provider: AiProviderId) {
  ctl?.abort();
  open.value = provider;
  text.value = "";
  problem.value = null;
  void focusRow(provider, "input");
}
function cancel() {
  const provider = open.value;
  ctl?.abort();
  open.value = null;
  text.value = "";
  problem.value = null;
  if (provider) void focusRow(provider, "button");
}

async function save() {
  const provider = open.value;
  if (!provider || !text.value.trim() || checking.value) return;
  const mine = (ctl = new AbortController());
  checking.value = true;
  problem.value = null;
  try {
    const r = await api.setAiKey(provider, text.value.trim(), mine.signal);
    keys.value = r.keys;
    open.value = null;
    text.value = "";
    said.value = `${PROVIDERS[provider].name} key saved.`;
    emit("changed", provider, r.aiProvider);
    void focusRow(provider, "button");
  } catch (e) {
    if (e instanceof ApiError && e.status === STOPPED) return;
    problem.value = e instanceof Error ? e.message : String(e);
    void focusRow(provider, "input");
  } finally {
    if (ctl === mine) {
      ctl = null;
      checking.value = false;
    }
  }
}

// ---- Removing ----
const removing = ref<AiKey | null>(null);
/** Kept while the dialog fades out. */
const target = ref<AiKey | null>(null);
const name = computed(() => (target.value ? PROVIDERS[target.value.provider].name : ""));
const removeBusy = ref(false);
const removeProblem = ref<string | null>(null);
function askRemove(k: AiKey) {
  removeProblem.value = null;
  removing.value = target.value = k;
}
async function remove() {
  const k = removing.value;
  if (!k || removeBusy.value) return;
  removeBusy.value = true;
  removeProblem.value = null;
  try {
    const r = await api.setAiKey(k.provider, null);
    removing.value = null;
    keys.value = r.keys;
    said.value = `${PROVIDERS[k.provider].name} key removed.`;
    emit("changed", k.provider, r.aiProvider);
    void focusRow(k.provider, "button");
  } catch (e) {
    removeProblem.value = e instanceof Error ? e.message : String(e);
  } finally {
    removeBusy.value = false;
  }
}
</script>

<template>
  <section id="ai-keys" ref="root" class="scroll-mt-4 border-t border-line pt-8" aria-labelledby="ai-keys-h">
    <h2 id="ai-keys-h" class="text-section font-semibold">AI keys</h2>
    <p class="mt-1 max-w-[68ch] text-small text-fg-3">This workspace’s AI runs on these accounts. Keys are stored encrypted and never shown again.</p>
    <p class="sr-only" role="status">{{ said }}</p>
    <ul class="mt-4 divide-y divide-line border-y border-line">
      <li v-for="k in keys" :key="k.provider" :data-row="k.provider">
        <form v-if="open === k.provider" class="grid gap-3 px-4 py-3.5" @submit.prevent="save" @keydown.esc.stop="cancel">
          <label :for="`key-${k.provider}`" class="text-body font-medium">{{ PROVIDERS[k.provider].name }}</label>
          <div class="flex overflow-hidden rounded-md border border-line-strong focus-within:border-accent">
            <input
              :id="`key-${k.provider}`"
              v-model="text"
              type="password"
              autocomplete="off"
              spellcheck="false"
              maxlength="300"
              class="h-[38px] min-w-0 flex-1 bg-transparent px-3 text-body outline-none placeholder:text-fg-3"
              placeholder="Paste your key"
              :readonly="checking"
              :aria-invalid="!!problem || undefined"
              :aria-describedby="`key-${k.provider}-line`"
            />
            <button class="btn h-[38px] shrink-0 rounded-none" :class="checking ? 'bg-raised text-fg-2 disabled:opacity-100' : 'btn-primary'" :disabled="checking || !text.trim()">
              {{ checking ? "Checking…" : "Check and save" }}
            </button>
          </div>
          <div class="flex items-center gap-3 text-small">
            <span :id="`key-${k.provider}-line`" class="min-w-0 flex-1" :role="problem ? 'alert' : 'status'">
              <span v-if="problem" class="text-bad">{{ problem }}</span>
              <span v-else-if="checking" class="text-fg-2">Asking {{ PROVIDERS[k.provider].asks }} if the key works</span>
              <a v-else :href="PROVIDERS[k.provider].url" target="_blank" rel="noopener" class="text-accent hover:underline">{{ PROVIDERS[k.provider].from }}</a>
            </span>
            <button type="button" class="font-medium text-fg-2 hover:text-fg" @click="cancel">Cancel</button>
          </div>
        </form>

        <div v-else class="group flex min-h-[54px] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5" :class="k.source === 'workspace' && 'hover:bg-raised/60 focus-within:bg-raised/60'">
          <span class="w-[164px] shrink-0 text-body font-medium">{{ PROVIDERS[k.provider].name }}</span>
          <span class="min-w-[180px] flex-1 text-body text-fg-2">{{ PROVIDERS[k.provider].runs }}</span>
          <template v-if="k.source === 'workspace'">
            <span class="tnum text-small text-fg-2">Ends in {{ k.last4 }}</span>
            <span class="flex gap-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
              <button type="button" class="btn btn-secondary" :aria-label="`Replace the ${PROVIDERS[k.provider].name} key`" @click="openRow(k.provider)">Replace</button>
              <button type="button" class="btn btn-ghost hover:text-bad" :aria-label="`Remove the ${PROVIDERS[k.provider].name} key`" @click="askRemove(k)">Remove</button>
            </span>
          </template>
          <template v-else>
            <span v-if="k.source === 'app'" class="text-small text-fg-2">Uses the app’s key</span>
            <button type="button" class="btn btn-secondary" :aria-label="`Add key for ${PROVIDERS[k.provider].name}`" @click="openRow(k.provider)">Add key</button>
          </template>
        </div>
      </li>
    </ul>

    <Modal :open="!!removing" :title="`Remove the ${name} key?`" width="420px" :locked="removeBusy" @close="removing = null">
      <template #default="{ titleId }">
        <div v-if="target" class="grid gap-3.5 px-5 py-[18px]">
          <h2 :id="titleId" class="text-section font-semibold">Remove the {{ name }} key?</h2>
          <p class="text-body text-fg-2">{{ target.fallback ? `${name} goes back to the app’s key.` : PROVIDERS[target.provider].loses }}</p>
          <p v-if="removeProblem" role="alert" class="text-small text-bad">{{ removeProblem }}</p>
          <div class="flex gap-2">
            <button type="button" class="btn border border-bad text-bad hover:bg-bad-soft" :disabled="removeBusy" @click="remove">{{ removeBusy ? "Removing…" : `Remove ${name} key` }}</button>
            <button type="button" class="btn btn-ghost" data-autofocus :disabled="removeBusy" @click="removing = null">Cancel</button>
          </div>
        </div>
      </template>
    </Modal>
  </section>
</template>
