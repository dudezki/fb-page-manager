<script setup lang="ts">
import { ref, watch } from "vue";
import { api } from "../../api";
import { useAppStore } from "../../stores/app";

/**
 * Settings → a Page → AI Gateway key. Optional: with no key the Page uses the workspace's.
 * The key is write-only: the app never shows it again.
 */
const props = defineProps<{ pageId: string; pageName: string }>();
const store = useAppStore();
const hasKey = ref<boolean | null>(null);
const error = ref<string | null>(null);
const key = ref("");
const busy = ref<"save" | "remove" | null>(null);
const msg = ref<{ ok: boolean; text: string } | null>(null);

watch(
  () => props.pageId,
  async (id) => {
    hasKey.value = null;
    error.value = null;
    msg.value = null;
    key.value = "";
    try {
      hasKey.value = (await api.gatewayKey(id)).hasKey;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
  },
  { immediate: true },
);

async function run(kind: "save" | "remove") {
  if (busy.value) return;
  if (
    kind === "remove" &&
    !confirm(
      `Remove the AI Gateway key for ${props.pageName}? Its AI work goes back to the workspace's key.`,
    )
  )
    return;
  busy.value = kind;
  msg.value = null;
  try {
    const r = await api.setGatewayKey(
      props.pageId,
      kind === "save" ? key.value.trim() : null,
    );
    hasKey.value = r.hasKey;
    key.value = "";
    void store.refresh(); // its AI buttons follow
    msg.value = {
      ok: true,
      text: r.hasKey ? "Key checked and saved." : "Key removed.",
    };
  } catch (e) {
    msg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <section class="border-t border-line pt-8" aria-labelledby="gateway-key-h">
    <h2 id="gateway-key-h" class="text-section font-semibold">
      AI Gateway key
    </h2>
    <p v-if="error" role="alert" class="mt-4 text-small text-bad">
      {{ error }}
    </p>
    <div v-else-if="hasKey === null" class="mt-4" aria-hidden="true">
      <span class="bone block h-9 w-full rounded" />
    </div>
    <div v-else class="mt-4 grid gap-4">
      <label class="block">
        <span class="label">API key</span>
        <div class="flex gap-2">
          <input
            v-model="key"
            @keydown.enter.prevent="key.trim() && run('save')"
            type="password"
            autocomplete="off"
            spellcheck="false"
            class="field font-mono"
            :placeholder="
              hasKey
                ? 'Saved · paste a new one to replace it'
                : 'From Vercel: AI Gateway → API keys'
            "
          />
          <button
            type="button"
            class="btn btn-secondary shrink-0"
            :disabled="!key.trim() || !!busy"
            @click="run('save')"
          >
            {{ busy === "save" ? "Checking…" : "Save" }}
          </button>
        </div>
        <span class="mt-1.5 block text-cap text-fg-3"
          >Without a key, this Page uses the workspace's. Stored encrypted and
          never shown again.</span
        >
      </label>
      <div v-if="hasKey || msg" class="flex flex-wrap items-center gap-2">
        <button
          v-if="hasKey"
          type="button"
          class="btn btn-ghost hover:text-bad"
          :disabled="!!busy"
          @click="run('remove')"
        >
          Remove key
        </button>
        <p
          v-if="msg"
          role="status"
          class="text-small"
          :class="msg.ok ? 'result-ok' : 'result-bad'"
        >
          {{ msg.text }}
        </p>
      </div>
    </div>
  </section>
</template>
