<script setup lang="ts">
import { reactive, ref } from "vue";
import { api } from "../api";

/** Asks for access from the sign-in page (Figma 68, C). The answer never says whether the address is known. */
const emit = defineEmits<{ sent: [email: string] }>();
const form = reactive({ name: "", email: "", pages: "" });
const busy = ref(false);
const error = ref<string | null>(null);

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    await api.requestAccess({ ...form });
    emit("sent", form.email);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="space-y-5" @submit.prevent="submit">
    <p v-if="error" role="alert" class="notice notice-bad">{{ error }}</p>
    <label class="block">
      <span class="label">Full name</span>
      <input v-model.trim="form.name" type="text" required maxlength="80" autocomplete="name" class="field" />
    </label>
    <label class="block">
      <span class="label">Email</span>
      <input v-model="form.email" type="email" required maxlength="254" autocomplete="email" inputmode="email" class="field" />
    </label>
    <label class="block">
      <span class="label">Which Pages do you run? <span class="font-normal text-fg-3">(optional)</span></span>
      <textarea v-model="form.pages" maxlength="300" class="field h-[84px]! resize-none py-3!" />
    </label>
    <button class="btn btn-primary w-full" :disabled="busy">{{ busy ? "Sending…" : "Send request" }}</button>
  </form>
</template>
