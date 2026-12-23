<script setup lang="ts">
/**
 * The brand side of the account screens (Figma board 67): one hook, one sentence, three points, over a picture
 * with two example cards. Shown from 1024px up; AuthShell doesn't render it on smaller screens, so phones never
 * download the pictures. The cards are examples, drawn in HTML and hidden from screen readers.
 */
const points = ["A week planned in one go", "One inbox for every Page", "You approve every post"];
</script>

<template>
  <aside class="auth-panel relative flex min-h-dvh flex-col justify-end overflow-hidden bg-sidebar p-14">
    <div class="pointer-events-none absolute inset-0 select-none" aria-hidden="true">
      <div class="auth-card auth-card-post absolute top-16 right-14 w-[232px] overflow-hidden rounded-xl border border-line-strong bg-surface">
        <img src="/auth/card.jpg" alt="" width="232" height="150" class="h-[150px] w-full object-cover" />
        <div class="px-3.5 pt-3 pb-3.5">
          <span class="inline-block rounded-full bg-warn-soft px-2 py-[3px] text-cap font-medium text-warn">Scheduled · Today, 6:00 PM</span>
          <p class="mt-1.5 text-body font-medium text-fg">The Lantern Keeper</p>
          <p class="mt-1 text-cap text-fg-3">Caption written by AI, approved by you</p>
        </div>
      </div>
      <div class="auth-card auth-card-reply absolute top-[190px] left-14 w-[280px] rounded-xl border border-line-strong bg-surface px-4 py-3.5">
        <p class="flex items-center gap-2 text-small text-fg-2"><span class="size-6 shrink-0 rounded-full bg-raised" />Mara asked when part 2 is out</p>
        <span class="mt-2.5 inline-block rounded-full bg-accent-soft px-2 py-[3px] text-cap font-medium text-accent">AI draft</span>
        <p class="mt-2.5 text-body text-fg">Part 2 lands Friday at 6. Want a reminder when it’s up?</p>
        <span class="mt-2.5 inline-block rounded-lg bg-accent px-3.5 py-1.5 text-small font-semibold text-accent-on">Send</span>
      </div>
    </div>

    <div class="relative max-w-[640px]">
      <p class="text-[40px] leading-[46px] font-semibold tracking-[-0.02em] text-balance text-fg">Your Pages never go quiet.</p>
      <p class="mt-4 max-w-[58ch] text-[17px] leading-[25px] text-fg-2">
        Plan a week of posts, answer every comment and message, and let AI draft the rest. Nothing goes out without you.
      </p>
      <ul class="mt-7 flex flex-wrap items-center gap-x-4 gap-y-2 text-small font-medium text-fg">
        <li v-for="(p, i) in points" :key="p" class="flex items-center gap-4">
          <span v-if="i" class="h-3.5 w-px bg-line-strong" aria-hidden="true" />{{ p }}
        </li>
      </ul>
    </div>
  </aside>
</template>

<style scoped>
/* The picture fades into the panel colour so the hook always sits on a solid ground. */
.auth-panel {
  background-image:
    linear-gradient(
      to bottom,
      color-mix(in srgb, var(--color-sidebar) 25%, transparent) 0%,
      color-mix(in srgb, var(--color-sidebar) 70%, transparent) 45%,
      var(--color-sidebar) 72%
    ),
    url("/auth/panel.jpg");
  background-size: cover;
  background-position: center top;
}
.auth-card {
  box-shadow: 0 12px 32px rgb(0 0 0 / 0.45);
  animation: auth-rise 600ms var(--ease-out-expo) both;
}
.auth-card-reply {
  animation-delay: 120ms;
}
@keyframes auth-rise {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
}
/* Short windows: the cards would sit on the hook, so they step aside. */
@media (max-height: 640px) {
  .auth-card {
    display: none;
  }
}
</style>
