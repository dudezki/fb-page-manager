<script setup lang="ts">
import Modal from "../Modal.vue";

/** Asks once before something that changes what customers get, or that throws work away. The button says what it does. */
defineProps<{ open: boolean; title: string; text: string; action: string; danger?: boolean; busy?: boolean; error?: string | null }>();
const emit = defineEmits<{ close: []; confirm: [] }>();
</script>

<template>
  <Modal v-slot="{ titleId }" :open="open" :title="title" width="440px" :locked="busy" @close="emit('close')">
    <div class="p-5">
      <h2 :id="titleId" class="text-section font-semibold text-fg">{{ title }}</h2>
      <p class="mt-3 text-small text-fg-2">{{ text }}</p>
      <p v-if="error" role="alert" class="result-bad mt-3 text-small">{{ error }}</p>
      <div class="mt-4 flex flex-wrap justify-end gap-2 max-md:flex-col-reverse">
        <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('close')">Cancel</button>
        <button type="button" data-autofocus class="btn" :class="danger ? 'bg-bad text-app hover:brightness-110' : 'btn-primary'" :disabled="busy" @click="emit('confirm')">{{ action }}</button>
      </div>
    </div>
  </Modal>
</template>
