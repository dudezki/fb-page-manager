import { createPinia } from "pinia";
import { createApp } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import { setSignedOutHandler } from "./api";
import App from "./App.vue";
import { installMediaLoading } from "./lib/mediaLoading";
import { useAppStore } from "./stores/app";
import { watchAttention } from "./lib/attention";
import "./style.css";

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/login", name: "login", component: () => import("./views/LoginView.vue"), meta: { title: "Sign in", public: true } },
    // The sign-in view again, so the panel beside the form carries on between the two.
    { path: "/request-access", name: "request-access", component: () => import("./views/LoginView.vue"), meta: { title: "Request access", public: true } },
    { path: "/set-password", name: "set-password", component: () => import("./views/SetPasswordView.vue"), meta: { title: "Set your password", public: true } },
    // An AI app sends the person here to say yes. `bare`: signed in, but without the app around it. Contributors are told whose job it is.
    { path: "/connect-ai", name: "connect-ai", component: () => import("./views/ConnectAiView.vue"), meta: { title: "Connect an AI app", bare: true } },
    { path: "/", name: "home", component: () => import("./views/HomeView.vue"), meta: { title: "Home" } },
    // Uploads, Posts and Videos are one page, Content (Figma 72). Route names are kept; the old addresses redirect below.
    { path: "/content", name: "batches", component: () => import("./views/ContentView.vue"), meta: { title: "Content" } },
    { path: "/content/scheduled", name: "content-scheduled", component: () => import("./views/ContentView.vue"), meta: { title: "Content" } },
    { path: "/content/published", name: "videos", component: () => import("./views/ContentView.vue"), meta: { title: "Content" } },
    { path: "/content/upload", name: "new-batch", component: () => import("./views/NewBatchView.vue"), meta: { title: "Upload a movie" } },
    { path: "/content/movies/:id", name: "batch", component: () => import("./views/BatchView.vue"), props: true, meta: { title: "Movie" } },
    { path: "/content/posts/:id", name: "post", component: () => import("./views/PostView.vue"), props: true, meta: { title: "Post", owner: true } },
    { path: "/batches", redirect: (to) => ({ name: "batches", query: to.query, hash: to.hash }) },
    { path: "/batches/new", redirect: (to) => ({ name: "new-batch", query: to.query, hash: to.hash }) },
    { path: "/batches/:id", redirect: (to) => ({ name: "batch", params: to.params, query: to.query, hash: to.hash }) },
    { path: "/posts", redirect: (to) => ({ name: "batches", query: { ...to.query, type: "photos" }, hash: to.hash }) },
    { path: "/posts/:id", redirect: (to) => ({ name: "post", params: to.params, query: to.query, hash: to.hash }) },
    { path: "/videos", redirect: (to) => ({ name: "videos", query: to.query, hash: to.hash }) },
    { path: "/calendar", name: "calendar", component: () => import("./views/CalendarView.vue"), meta: { title: "Calendar" } },
    { path: "/calendar/week/:id", name: "week-plan", component: () => import("./views/WeekPlanView.vue"), props: true, meta: { title: "Week plan", owner: true } },
    { path: "/post", redirect: { name: "batches", query: { type: "photos" } } }, // the first link to this page
    // Characters is a tab of Assets (Figma 72 D); the route keeps its name so links to it still work.
    { path: "/assets", name: "assets", component: () => import("./views/AssetsView.vue"), meta: { title: "Assets", owner: true } },
    { path: "/assets/characters", name: "characters", component: () => import("./views/AssetsView.vue"), meta: { title: "Characters", owner: true } },
    { path: "/characters", redirect: (to) => ({ name: "characters", query: to.query, hash: to.hash }) },
    { path: "/inbox", name: "inbox", component: () => import("./views/InboxView.vue"), meta: { title: "Inbox" } },
    { path: "/inbox/:threadId", name: "inbox-thread", component: () => import("./views/InboxView.vue"), props: true, meta: { title: "Inbox" } },
    // Contributors get a line saying whose job it is, not a silent redirect (Figma 51), so no `owner` here.
    { path: "/automation", name: "automation", component: () => import("./views/AutomationView.vue"), meta: { title: "Automation" } },
    { path: "/automation/:pageId", name: "automation-page", component: () => import("./views/AutomationPageView.vue"), props: true, meta: { title: "Automation" } },
    { path: "/automation/:pageId/activity", name: "automation-activity", component: () => import("./views/AutomationPageView.vue"), props: true, meta: { title: "Automation activity" } },
    { path: "/automation/:pageId/activity/:runId", name: "automation-run", component: () => import("./views/AutomationPageView.vue"), props: true, meta: { title: "Automation activity" } },
    // Page data's plan and audience are tabs of Home (Figma 72 E); its profile is in the Page's settings.
    { path: "/plan", name: "page-data", component: () => import("./views/HomeView.vue"), meta: { title: "Content plan", owner: true } },
    // Earnings is a tab of Home too (Figma 94 C).
    { path: "/earnings", name: "earnings", component: () => import("./views/HomeView.vue"), meta: { title: "Earnings", owner: true } },
    { path: "/audience", name: "audience", component: () => import("./views/HomeView.vue"), meta: { title: "Audience", owner: true } },
    { path: "/page-data", redirect: (to) => ({ name: "page-data", query: to.query, hash: to.hash }) },
    // People and AI spend are panes of Settings (Figma 72 F). The old addresses redirect below.
    { path: "/settings/people", name: "users", component: () => import("./views/SettingsView.vue"), meta: { title: "People", owner: true } },
    { path: "/settings/ai-spend", name: "ai-spend", component: () => import("./views/SettingsView.vue"), meta: { title: "AI spend and budget", owner: true } },
    // Named without "settings" because phones get what waits for a yes (App.vue, desktopOnly).
    { path: "/settings/ai-integrations", name: "ai-integrations", component: () => import("./views/SettingsView.vue"), meta: { title: "AI integrations", owner: true } },
    { path: "/settings/ai-integrations/:id", name: "ai-integration", component: () => import("./views/SettingsView.vue"), props: true, meta: { title: "AI integration", owner: true } },
    // One request an AI app prepared: where the app's link leads (Figma 85 C).
    // Several videos asked for at once: one list, one yes (Figma 109 D).
    { path: "/approve/list/:id", name: "approve-list", component: () => import("./views/ApproveListView.vue"), props: true, meta: { title: "Waiting for you", owner: true } },
    { path: "/approve/:id", name: "approve", component: () => import("./views/ApproveView.vue"), props: true, meta: { title: "Waiting for you", owner: true } },
    { path: "/ai-spend", redirect: (to) => ({ name: "ai-spend", query: to.query, hash: to.hash }) },
    { path: "/users", redirect: (to) => ({ name: "users", query: to.query, hash: to.hash }) },
    { path: "/settings", name: "settings", component: () => import("./views/SettingsView.vue"), meta: { title: "Settings", owner: true } },
    {
      path: "/settings/connect",
      name: "settings-connect",
      component: () => import("./views/SettingsView.vue"),
      meta: { title: "Connect a Page", owner: true },
    },
    {
      path: "/settings/artwork-models",
      name: "settings-artwork",
      component: () => import("./views/SettingsView.vue"),
      meta: { title: "Artwork models", owner: true },
    },
    {
      path: "/settings/wardrobe",
      name: "settings-wardrobe",
      component: () => import("./views/SettingsView.vue"),
      meta: { title: "Wardrobe", owner: true },
    },
    {
      path: "/settings/pages/:pageId",
      name: "settings-page",
      component: () => import("./views/SettingsView.vue"),
      props: true,
      meta: { title: "Page settings", owner: true },
    },
    { path: "/:rest(.*)*", redirect: "/" },
  ],
  scrollBehavior: (to, from) => (to.hash ? { el: to.hash, top: 16 } : to.path === from.path ? undefined : { top: 0 }),
});

const pinia = createPinia();
const store = useAppStore(pinia);

const safeNext = (n: unknown) => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") ? n : "/");

router.beforeEach(async (to) => {
  // Sent here by the check below: the server has just said nobody is signed in, so don't ask it again.
  if (to.name === "login" && to.redirectedFrom) return true;
  // Already signed in (e.g. a reload right after signing in): skip the sign-in screen.
  if (to.name === "login") return store.me || (await store.loadMe()) ? safeNext(to.query.next) : true;
  if (to.meta.public) return true;
  if (!store.me && !(await store.loadMe())) return { name: "login", query: to.fullPath !== "/" ? { next: to.fullPath } : {} };
  if (to.meta.owner && !store.isOwner) return { name: "home" };
  // Links to a chat from outside name its Page, because the Inbox shows one Page at a time.
  if (to.name === "inbox-thread" && typeof to.query.page === "string") {
    store.selectPage(to.query.page);
    return { name: "inbox-thread", params: to.params, replace: true };
  }
  // Connecting a Page used to be a section of the defaults; keep old links working.
  if (to.name === "settings" && to.hash === "#connect") return { name: "settings-connect" };
  // The AI budget moved from the defaults to the spend pane.
  if (to.name === "settings" && to.hash === "#ai-budget") return { name: "ai-spend", hash: "#ai-budget" };
  return true;
});

/**
 * After a deploy, a tab opened earlier still asks for the old app files, which no longer exist, so
 * moving to another screen (e.g. sign-in → dashboard) fails. Load the target address fresh to pick up
 * the new version. A short guard stops a reload loop if the files are genuinely unavailable.
 */
const RELOAD_KEY = "app-version-reload";
function reloadForNewVersion(path?: string) {
  const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
  if (Date.now() - last < 30_000) return false;
  sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  if (path) window.location.assign(path);
  else window.location.reload();
  return true;
}
const isStaleChunk = (e: unknown) =>
  /dynamically imported module|Importing a module script failed|error loading dynamically imported|Failed to fetch/i.test(
    e instanceof Error ? e.message : String(e),
  );
router.onError((error, to) => {
  if (isStaleChunk(error)) reloadForNewVersion(to.fullPath);
});

setSignedOutHandler(() => {
  // Only a session that ends while in use redirects here; first-load checks are handled by the guard above
  // (redirecting from here too would loop with the guard's own sign-in check).
  const wasSignedIn = !!store.me;
  store.reset();
  const at = router.currentRoute.value;
  // An AI app's request to connect would be lost without its address, so sign-in leads back to it.
  if (wasSignedIn && !at.meta.public) void router.push({ name: "login", query: at.meta.bare ? { next: at.fullPath } : {} });
});

installMediaLoading();
watchAttention();
createApp(App).use(pinia).use(router).mount("#app");
