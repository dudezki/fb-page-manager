<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { api } from "../api";
import AuthShell from "../components/AuthShell.vue";
import { useAppStore } from "../stores/app";

const store = useAppStore();
const router = useRouter();
// The token is in the URL fragment so it never reaches server logs. Clear it from the address bar right away.
const token = new URLSearchParams(location.hash.slice(1)).get("t") ?? "";
history.replaceState(null, "", location.pathname);

const info = ref<{ email: string; name: string; purpose: "invite" | "reset" } | null>(null);
const linkError = ref<string | null>(null);
const name = ref("");
const password = ref("");
const confirm = ref("");
const busy = ref(false);
const error = ref<string | null>(null);

const tooShort = computed(() => password.value.length > 0 && password.value.length < 12);
const mismatch = computed(() => confirm.value.length > 0 && confirm.value !== password.value);

onMounted(async () => {
  if (!token) {
    linkError.value = "This page needs the link from your email. Open the email and use its button.";
    return;
  }
  try {
    info.value = await api.linkInfo(token);
    name.value = info.value.name;
  } catch (e) {
    linkError.value = e instanceof Error ? e.message : String(e);
  }
});

async function submit() {
  if (password.value.length < 12 || password.value !== confirm.value) return;
  busy.value = true;
  error.value = null;
  try {
    await api.setPassword(token, password.value, name.value);
    store.reset();
    await store.loadMe();
    await router.replace("/");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthShell v-if="linkError" title="This link doesn't work" :lead="linkError">
    <RouterLink to="/login" class="btn btn-secondary">Go to sign in</RouterLink>
  </AuthShell>
  <AuthShell
    v-else-if="info"
    :title="info.purpose === 'invite' ? 'Set up your account' : 'Choose a new password'"
    :lead="`For ${info.email}`"
  >
    <form class="space-y-4" @submit.prevent="submit">
      <label v-if="info.purpose === 'invite'" class="block">
        <span class="label">Your name</span>
        <input v-model="name" type="text" maxlength="80" autocomplete="name" class="field mt-1.5 w-full" />
      </label>
      <label class="block">
        <span class="label">Password</span>
        <input
          v-model="password"
          type="password"
          required
          minlength="12"
          autocomplete="new-password"
          class="field mt-1.5 w-full"
          :aria-invalid="tooShort"
          aria-describedby="pw-hint"
        />
        <span id="pw-hint" class="mt-1 block text-cap" :class="tooShort ? 'text-warn' : 'text-fg-3'">At least 12 characters. A short sentence works well.</span>
      </label>
      <label class="block">
        <span class="label">Confirm password</span>
        <input v-model="confirm" type="password" required autocomplete="new-password" class="field mt-1.5 w-full" :aria-invalid="mismatch" />
        <span v-if="mismatch" class="mt-1 block text-cap text-warn">The passwords don't match.</span>
      </label>
      <p v-if="error" role="alert" class="rounded-md bg-bad-soft px-3 py-2 text-small text-bad">{{ error }}</p>
      <button class="btn btn-primary w-full justify-center" :disabled="busy || password.length < 12 || password !== confirm">
        {{ busy ? "Saving…" : "Save and sign in" }}
      </button>
    </form>
  </AuthShell>
  <AuthShell v-else title="Checking your link…" />
</template>
