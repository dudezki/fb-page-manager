<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { ApiError, api } from "../api";
import AuthShell from "../components/AuthShell.vue";
import RequestAccessForm from "../components/RequestAccessForm.vue";
import { useAppStore } from "../stores/app";

const store = useAppStore();
const route = useRoute();
const router = useRouter();
const mode = ref<"login" | "forgot" | "sent">("login");
const email = ref("");
const password = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
/** A wrong email or password is said under the password; anything else (too many attempts, a disabled account) above the form. */
const wrong = ref(false);
const show = ref(false);
const passwordInput = ref<HTMLInputElement | null>(null);

// /request-access is this view too. `requested` is the address a request was just sent for.
const requesting = computed(() => route.name === "request-access");
const requested = ref<string | null>(null);
watch(requesting, () => {
  requested.value = null;
  mode.value = "login";
  error.value = null;
  wrong.value = false;
});

const heading = computed(() => {
  if (requesting.value) {
    return requested.value
      ? { title: "Request sent", lead: `We’ll email ${requested.value} when it’s approved.` }
      : { title: "Request access", lead: "We’ll email you when you’re approved." };
  }
  if (mode.value === "forgot") return { title: "Reset your password", lead: "Enter your account email. If it has an account, we will send a reset link that works for 2 hours." };
  if (mode.value === "sent") return { title: "Check your email", lead: `If ${email.value} has an account, a reset link is on its way.` };
  return { title: "Sign in to Page Manager", lead: "to continue to your workspace" };
});

/** Only same-app paths are allowed after sign-in. */
const nextPath = () => {
  const n = typeof route.query.next === "string" ? route.query.next : "/";
  return n.startsWith("/") && !n.startsWith("//") ? n : "/";
};

async function submit() {
  busy.value = true;
  error.value = null;
  wrong.value = false;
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
    wrong.value = mode.value === "login" && e instanceof ApiError && e.status === 401;
    if (wrong.value) void nextTick(() => passwordInput.value?.focus());
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <!-- One shell for every step, so the panel beside the form carries on. -->
  <AuthShell :title="heading.title" :lead="heading.lead">
    <template v-if="requesting">
      <RequestAccessForm v-if="!requested" @sent="requested = $event" />
      <p class="text-body text-fg-2" :class="{ 'mt-6': !requested }">
        <template v-if="!requested">Already have an account? </template>
        <RouterLink to="/login" class="auth-link">{{ requested ? "Back to sign in" : "Sign in" }}</RouterLink>
      </p>
    </template>
    <form v-else-if="mode !== 'sent'" class="space-y-5" @submit.prevent="submit">
      <p v-if="error && !wrong" role="alert" class="notice notice-bad">{{ error }}</p>
      <label class="block">
        <span class="label">Email</span>
        <input v-model="email" type="email" required autocomplete="email" inputmode="email" class="field" />
      </label>
      <div v-if="mode === 'login'">
        <label class="label" for="login-password">Password</label>
        <div class="relative">
          <input
            id="login-password"
            ref="passwordInput"
            v-model="password"
            :type="show ? 'text' : 'password'"
            required
            autocomplete="current-password"
            class="field pr-16!"
            :class="wrong && 'border-bad!'"
            :aria-invalid="wrong"
            :aria-describedby="wrong ? 'login-error' : undefined"
          />
          <button
            type="button"
            class="absolute inset-y-0 right-0 px-3.5 text-body font-medium text-accent hover:text-fg"
            :aria-pressed="show"
            @click="show = !show"
          >
            {{ show ? "Hide" : "Show" }}<span class="sr-only"> password</span>
          </button>
        </div>
        <p v-if="wrong" id="login-error" role="alert" class="mt-1.5 text-small text-bad">{{ error }}</p>
      </div>
      <button v-if="mode === 'login'" type="button" class="auth-link block" @click="((mode = 'forgot'), (error = null), (wrong = false))">Forgot your password?</button>
      <button class="btn btn-primary w-full" :disabled="busy">
        {{ busy ? "Please wait…" : mode === "login" ? "Sign in" : "Send reset link" }}
      </button>
    </form>
    <button v-if="!requesting && mode !== 'login'" class="auth-link mt-5" @click="((mode = 'login'), (error = null))">Back to sign in</button>
    <p v-if="!requesting && mode === 'login'" class="mt-6 text-body text-fg-2">New here? <RouterLink to="/request-access" class="auth-link">Request access</RouterLink></p>
  </AuthShell>
</template>
