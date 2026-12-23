<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import AuthPanel from "./AuthPanel.vue";
import Icon from "./Icon.vue";

/**
 * The account screens (sign in, reset, set password; Figma board 67): the task on the left, the brand panel on
 * the right. Below 1024px the panel is not rendered and the logo sits in a band on top.
 */
defineProps<{ title: string; lead?: string }>();

const query = window.matchMedia("(min-width: 1024px)");
const wide = ref(query.matches);
const onChange = () => (wide.value = query.matches);
onMounted(() => query.addEventListener("change", onChange));
onBeforeUnmount(() => query.removeEventListener("change", onChange));
</script>

<template>
  <div class="auth grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-[minmax(460px,520fr)_720fr] lg:grid-rows-1">
    <div class="flex h-[88px] items-center bg-sidebar px-5 sm:px-12 lg:col-start-1 lg:row-start-1 lg:h-auto lg:self-start lg:bg-transparent lg:pt-10">
      <p class="flex items-center gap-2.5">
        <span class="grid size-8 place-items-center rounded-md bg-accent-soft text-accent"><Icon name="play" :size="16" /></span>
        <span class="text-[15px] font-semibold">Page Manager</span>
      </p>
    </div>
    <main class="flex justify-center px-5 pt-8 pb-10 sm:px-12 lg:col-start-1 lg:row-start-1 lg:items-center lg:py-28">
      <div class="w-full max-w-[380px]">
        <h1 class="text-[26px] leading-8 font-semibold text-balance">{{ title }}</h1>
        <p v-if="lead" class="mt-2 text-[15px] leading-[22px] text-fg-2">{{ lead }}</p>
        <div class="mt-6"><slot /></div>
      </div>
    </main>
    <AuthPanel v-if="wide" class="lg:col-start-2 lg:row-span-full" />
  </div>
</template>

<style scoped>
/* Account screens are roomier than the app: 16px fields (no zoom on iOS) and a 52px main button. */
.auth :deep(.field) {
  height: 46px;
  padding: 0 14px;
  border-radius: 8px;
  background: var(--color-surface);
  font-size: 16px;
}
.auth :deep(.btn) {
  height: 52px;
  border-radius: 10px;
  font-size: 16px;
  font-weight: 600;
}
.auth :deep(.auth-link) {
  color: var(--color-accent);
  font-size: 14px;
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.auth :deep(.auth-link:hover) {
  color: #96c3ff;
}
</style>
