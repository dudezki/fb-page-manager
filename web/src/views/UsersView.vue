<script setup lang="ts">
import { nextTick, onMounted, reactive, ref } from "vue";
import PeopleSkeleton from "../components/skeletons/PeopleSkeleton.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { api, type AccessRequest, type User } from "../api";
import Icon from "../components/Icon.vue";
import PagePicker from "../components/PagePicker.vue";
import { ago } from "../format";
import { useAppStore } from "../stores/app";

const store = useAppStore();
const users = ref<User[]>([]);
const requests = ref<AccessRequest[]>([]);
const usersLoaded = ref(false);
const skeleton = useSkeleton(() => !usersLoaded.value);
const loadError = ref<string | null>(null);

const invite = reactive({ email: "", name: "", pageIds: [] as string[], uploadsPerDay: 10, aiPerDay: 40 });
const inviteBusy = ref(false);
const inviteMsg = ref<{ ok: boolean; text: string } | null>(null);

// One person is edited at a time; their draft lives here until saved.
const editing = ref<string | null>(null);
const draft = reactive({ pageIds: [] as string[], uploadsPerDay: 0, aiPerDay: 0 });
const rowBusy = ref<string | null>(null);
const rowMsg = ref<{ id: string; ok: boolean; text: string } | null>(null);

const pageNames = (ids: string[]) => ids.map((id) => store.pages.find((p) => p.id === id)?.name ?? id).join(", ");

async function load() {
  try {
    [users.value, requests.value] = await Promise.all([api.users(), store.me?.user.isPlatformAdmin ? api.accessRequests() : []]);
    loadError.value = null;
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    usersLoaded.value = true;
  }
}
onMounted(load);

// Requests from the sign-in page. Approving fills in the invite below; sending it answers the request.
const inviteForm = ref<HTMLElement | null>(null);
const requestBusy = ref<string | null>(null);
const requestError = ref<string | null>(null);

async function approve(r: AccessRequest) {
  Object.assign(invite, { email: r.email, name: r.name, pageIds: [] });
  inviteMsg.value = null;
  await nextTick();
  inviteForm.value?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  // Name and email are filled in, so the next thing to do is choose the Pages.
  inviteForm.value?.querySelector<HTMLElement>("[aria-haspopup=listbox]")?.focus({ preventScroll: true });
}

async function decline(r: AccessRequest) {
  requestBusy.value = r.id;
  requestError.value = null;
  try {
    await api.declineRequest(r.id);
    requests.value = requests.value.filter((x) => x.id !== r.id);
  } catch (e) {
    requestError.value = e instanceof Error ? e.message : String(e);
  } finally {
    requestBusy.value = null;
  }
}

async function sendInvite() {
  inviteBusy.value = true;
  inviteMsg.value = null;
  try {
    const u = await api.invite({ ...invite, email: invite.email.trim() });
    inviteMsg.value = { ok: true, text: `Invite sent to ${u.email}. The link works for 72 hours.` };
    Object.assign(invite, { email: "", name: "", pageIds: [] });
    await load();
  } catch (e) {
    inviteMsg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    inviteBusy.value = false;
  }
}

function startEdit(u: User) {
  editing.value = u.id;
  Object.assign(draft, { pageIds: [...u.pageIds], uploadsPerDay: u.uploadsPerDay, aiPerDay: u.aiPerDay });
  rowMsg.value = null;
}

async function run(u: User, fn: () => Promise<unknown>, done: string) {
  rowBusy.value = u.id;
  rowMsg.value = null;
  try {
    await fn();
    rowMsg.value = { id: u.id, ok: true, text: done };
    await load();
  } catch (e) {
    rowMsg.value = { id: u.id, ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    rowBusy.value = null;
  }
}

const saveEdit = (u: User) =>
  run(u, () => api.updateUser(u.id, { ...draft }), "Saved.").then(() => {
    if (rowMsg.value?.ok) editing.value = null;
  });
const toggleStatus = (u: User) =>
  run(
    u,
    () => api.updateUser(u.id, { status: u.status === "disabled" ? "active" : "disabled" }),
    u.status === "disabled" ? "Access restored." : "Access removed and signed out.",
  );
const resend = (u: User) => run(u, () => api.resendInvite(u.id), u.status === "invited" ? "New invite sent." : "Password reset link sent.");
</script>

<template>
  <header class="mb-6">
    <h1 class="text-page font-semibold">People</h1>
    <p class="mt-1 max-w-[64ch] text-small text-fg-3">
      Contributors upload movies and write captions for the Pages you assign them. They can't post, schedule, connect Pages or change settings.
    </p>
  </header>

  <p v-if="store.me && !store.me.app.mailConfigured" role="alert" class="notice notice-warn mb-4">
    Email isn't set up, so invites can't be sent. Add GMAIL_USER and GMAIL_APP_PASSWORD to the Vercel project.
  </p>

  <!-- Invite -->
  <section ref="inviteForm" class="panel mb-6 p-5" aria-labelledby="invite-h">
    <h2 id="invite-h" class="text-section font-semibold">Invite a contributor</h2>
    <form class="mt-4 space-y-4" @submit.prevent="sendInvite">
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="block">
          <span class="label">Email</span>
          <input v-model="invite.email" type="email" required maxlength="254" autocomplete="off" class="field mt-1.5 w-full" />
        </label>
        <label class="block">
          <span class="label">Name <span class="font-normal text-fg-3">(optional)</span></span>
          <input v-model="invite.name" type="text" maxlength="80" autocomplete="off" class="field mt-1.5 w-full" />
        </label>
      </div>
      <PagePicker v-model="invite.pageIds" :pages="store.pages" legend="Pages they can work on" />
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="block">
          <span class="label">Uploads per 24 hours</span>
          <input v-model.number="invite.uploadsPerDay" type="number" min="0" max="500" required class="field tnum mt-1.5 w-full" />
        </label>
        <label class="block">
          <span class="label">AI captions per 24 hours</span>
          <input v-model.number="invite.aiPerDay" type="number" min="0" max="2000" required class="field tnum mt-1.5 w-full" />
        </label>
      </div>
      <p v-if="inviteMsg" role="status" class="notice" :class="inviteMsg.ok ? 'notice-ok' : 'notice-bad'">
        {{ inviteMsg.text }}
      </p>
      <div class="flex flex-wrap items-center gap-3">
        <button class="btn btn-primary" :disabled="inviteBusy || !invite.pageIds.length">{{ inviteBusy ? "Sending…" : "Send invite" }}</button>
        <span v-if="!invite.pageIds.length" class="text-cap text-fg-3">Pick at least one Page.</span>
      </div>
    </form>
  </section>

  <p v-if="loadError" role="alert" class="notice notice-bad mb-4">{{ loadError }}</p>

  <!-- Requests for access (Figma 68, D): only there while someone waits for an answer. -->
  <section v-if="requests.length" class="panel fade-in mb-6" aria-labelledby="requests-h">
    <h2 id="requests-h" class="px-5 py-3.5 text-section font-semibold">{{ requests.length }} {{ requests.length === 1 ? "request" : "requests" }}</h2>
    <p v-if="requestError" role="alert" class="notice notice-bad mx-5 mb-3.5">{{ requestError }}</p>
    <ul class="divide-y divide-line border-t border-line">
      <li v-for="r in requests" :key="r.id" class="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
        <div class="min-w-0 flex-1 basis-[200px]">
          <p class="text-body font-medium break-words">{{ r.name }}</p>
          <p class="text-small break-all text-fg-3">{{ r.email }}</p>
        </div>
        <p v-if="r.pages" class="min-w-0 flex-1 basis-[200px] text-body break-words text-fg-2">{{ r.pages }}</p>
        <p class="text-small text-fg-3">{{ ago(r.createdAt) }}</p>
        <div class="flex gap-1.5">
          <button class="btn btn-ghost h-8 text-small" :disabled="requestBusy === r.id" :aria-label="`Decline ${r.name}`" @click="decline(r)">Decline</button>
          <button class="btn btn-secondary h-8 text-small" :disabled="requestBusy === r.id" :aria-label="`Approve ${r.name}…`" @click="approve(r)">Approve…</button>
        </div>
      </li>
    </ul>
  </section>

  <!-- People -->
  <PeopleSkeleton v-if="skeleton" />
  <ul v-else-if="usersLoaded" class="panel fade-in divide-y divide-line">
    <li v-for="u in users" :key="u.id" class="px-5 py-4">
      <div class="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div class="min-w-0 flex-1">
          <p class="flex flex-wrap items-center gap-2">
            <span class="text-body font-medium">{{ u.name || u.email }}</span>
            <span
              class="rounded-full px-2 py-0.5 text-cap"
              :class="
                u.role === 'owner'
                  ? 'bg-accent-soft text-accent'
                  : u.status === 'invited'
                    ? 'bg-warn-soft text-warn'
                    : u.status === 'disabled'
                      ? 'bg-bad-soft text-bad'
                      : 'bg-raised text-fg-2'
              "
            >
              {{ u.role === "owner" ? "Super admin" : u.status === "invited" ? "Invite pending" : u.status === "disabled" ? "No access" : "Contributor" }}
            </span>
          </p>
          <p class="text-small text-fg-3">
            {{ u.name ? u.email + " · " : "" }}{{ u.lastLoginAt ? `Last signed in ${ago(u.lastLoginAt)}` : "Hasn't signed in yet" }}
          </p>
          <p v-if="u.role === 'contributor' && editing !== u.id" class="tnum mt-1 text-small text-fg-2">
            {{ u.pageIds.length ? pageNames(u.pageIds) : "No Pages assigned" }} · {{ u.usage?.uploads ?? 0 }}/{{ u.uploadsPerDay }} uploads ·
            {{ u.usage?.ai ?? 0 }}/{{ u.aiPerDay }} AI today
          </p>
        </div>
        <div v-if="u.role === 'contributor' && editing !== u.id" class="flex flex-wrap gap-1.5">
          <button class="btn btn-secondary h-8 text-small" :disabled="rowBusy === u.id" @click="startEdit(u)"><Icon name="edit" /> Pages and limits</button>
          <button
            v-if="u.status !== 'disabled'"
            class="btn btn-ghost h-8 text-small"
            :disabled="rowBusy === u.id || !store.me?.app.mailConfigured"
            @click="resend(u)"
          >
            {{ u.status === "invited" ? "Resend invite" : "Send reset link" }}
          </button>
          <button
            v-if="u.status !== 'invited'"
            class="btn btn-ghost h-8 text-small"
            :class="u.status === 'disabled' ? '' : 'text-bad'"
            :disabled="rowBusy === u.id"
            @click="toggleStatus(u)"
          >
            {{ u.status === "disabled" ? "Restore access" : "Remove access" }}
          </button>
        </div>
      </div>

      <form v-if="editing === u.id" class="mt-4 space-y-4" @submit.prevent="saveEdit(u)">
        <PagePicker v-model="draft.pageIds" :pages="store.pages" legend="Pages they can work on" />
        <div class="grid max-w-[480px] gap-3 sm:grid-cols-2">
          <label class="block">
            <span class="label">Uploads per 24 hours</span>
            <input v-model.number="draft.uploadsPerDay" type="number" min="0" max="500" required class="field tnum mt-1.5 w-full" />
          </label>
          <label class="block">
            <span class="label">AI captions per 24 hours</span>
            <input v-model.number="draft.aiPerDay" type="number" min="0" max="2000" required class="field tnum mt-1.5 w-full" />
          </label>
        </div>
        <div class="flex gap-2">
          <button class="btn btn-primary h-8 text-small" :disabled="rowBusy === u.id">Save</button>
          <button type="button" class="btn btn-ghost h-8 text-small" @click="editing = null">Cancel</button>
        </div>
      </form>
      <p v-if="rowMsg?.id === u.id" role="status" class="mt-2 text-small" :class="rowMsg.ok ? 'result-ok' : 'result-bad'">{{ rowMsg.text }}</p>
    </li>
  </ul>
</template>
