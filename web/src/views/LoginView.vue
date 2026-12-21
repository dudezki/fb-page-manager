<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "../api";
import AuthShell from "../components/AuthShell.vue";
import { useAppStore } from "../stores/app";

const store = useAppStore();
const route = useRoute();
const router = useRouter();
const mode = ref<"login" | "forgot" | "sent">("login");
const email = ref("");
const password = ref("");
const busy = ref(false);
const error = ref<string | null>(null);

/** Only same-app paths are allowed after sign-in. */
const nextPath = () => {
  const n = typeof route.query.next === "string" ? route.query.next : "/";
  return n.startsWith("/") && !n.startsWith("//") ? n : "/";
};

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    if (mode.value === "login") {
      await api.login(email.value, password.value);
      store.reset();
      await store.loadMe();
      await router.replace(nextPath());
    } else {
      await api.forgot(email.value);
      mode.value = "sent";
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthShell
    :title="mode === 'login' ? 'Sign in' : mode === 'forgot' ? 'Reset your password' : 'Check your email'"
    :lead="
      mode === 'forgot'
        ? 'Enter your account email. If it has an account, we will send a reset link that works for 2 hours.'
        : mode === 'sent'
          ? `If ${email} has an account, a reset link is on its way.`
          : undefined
    "
  >
    <form v-if="mode !== 'sent'" class="space-y-4" @submit.prevent="submit">
      <label class="block">
        <span class="label">Email</span>
        <input v-model="email" type="email" required autocomplete="email" class="field mt-1.5 w-full" />
      </label>
      <label v-if="mode === 'login'" class="block">
        <span class="label">Password</span>
        <input v-model="password" type="password" required autocomplete="current-password" class="field mt-1.5 w-full" />
      </label>
      <p v-if="error" role="alert" class="rounded-md bg-bad-soft px-3 py-2 text-small text-bad">{{ error }}</p>
      <button class="btn btn-primary w-full justify-center" :disabled="busy">
        {{ busy ? "Please wait…" : mode === "login" ? "Sign in" : "Send reset link" }}
      </button>
    </form>
    <button
      class="mt-5 text-small text-fg-2 underline underline-offset-4 hover:text-fg"
      @click="((mode = mode === 'login' ? 'forgot' : 'login'), (error = null))"
    >
      {{ mode === "login" ? "Forgot your password?" : "Back to sign in" }}
    </button>
    <p class="mt-8 text-cap text-fg-3">Access is by invitation from the Page owner.</p>
  </AuthShell>
</template>
