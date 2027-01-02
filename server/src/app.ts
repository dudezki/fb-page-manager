import Fastify, { type FastifyInstance } from "fastify";
import { AuthError, inviteOwner, sessionUser } from "./auth.js";
import { config } from "./config.js";
import { one, q } from "./db.js";
import { mailConfigured } from "./mail.js";
import { sameOrigin } from "./sameOrigin.js";
import { sameSecret } from "./sameSecret.js";
import { syncPage } from "./facebook/insights.js";
import { recoverStuckUploads, releasePostedVideos } from "./facebook/publish.js";
import { sweep } from "./automation/sweep.js";
import { runDuePosts } from "./plan/postAutomation.js";
import { apiRoutes } from "./routes/api.js";
import { automationRoutes } from "./routes/automation.js";
import { assetRoutes } from "./routes/assets.js";
import { inboxRoutes } from "./routes/inbox.js";
import { motionRoutes } from "./routes/motion.js";
import { motionCleanup } from "./motion/motion.js";
import { dropOldLooseReferences } from "./assets/assets.js";
import { pageDataRoutes } from "./routes/pageData.js";
import { calendarRoutes } from "./routes/calendar.js";
import { spendRoutes } from "./routes/spend.js";
import { studioRoutes } from "./routes/studio.js";
import { thumbnailResultRoutes } from "./routes/thumbnailResults.js";
import { ownPresetRoutes } from "./routes/ownPresets.js";
import { wardrobeRoutes } from "./routes/wardrobe.js";
import { MCP_PUBLIC, mcpRoutes } from "./routes/mcp.js";
import { aiConnectionRoutes } from "./routes/aiConnections.js";
import { cleanUploads } from "./aiApps/uploads.js";
import { cleanActions, forgetMessages, settleLost } from "./aiApps/actions.js";
import { cleanConnections } from "./aiApps/connections.js";
import { cleanMedia } from "./aiApps/media.js";
import { settleGroups } from "./aiApps/groups.js";
import { settleMovies } from "./aiApps/perform.js";
import { weekPlanRoutes } from "./routes/weekPlan.js";
import { FIRST_WORKSPACE } from "./migrations/workspaces.js";
import { inPageWorkspace, openContext } from "./workspace.js";
import { instagramRoutes } from "./routes/instagram.js";
import { accountUpkeep } from "./instagram/account.js";
import { youtubeRoutes } from "./routes/youtube.js";
import { todoRoutes } from "./routes/todo.js";
import { instagramCommentsRound } from "./instagram/comments.js";
import { youtubeCommentsRound } from "./youtube/comments.js";
import { channelUpkeep } from "./youtube/channels.js";
import { runUploads } from "./youtube/upload.js";
import { runPosts } from "./instagram/post.js";
import { runContentSync } from "./content/sync.js";

const PUBLIC = new Set(["/api/auth/login", "/api/auth/logout", "/api/auth/forgot", "/api/auth/request-access", "/api/auth/link", "/api/auth/set-password", "/api/cron/sync", "/api/cron/automation", "/api/cron/instagram", "/api/cron/youtube", "/api/cron/content", "/api/youtube/callback", ...MCP_PUBLIC]);
/** Meta calls each Page's webhook without a session; the route checks that Page's own verify token and app secret. */
const PUBLIC_PREFIXES = ["/api/webhooks/meta/", "/api/webhooks/motion/"];

/** AI apps: finishes large videos, closes requests whose work was cut off, and deletes messages and files no longer needed. */
async function aiAppsUpkeep() {
  for (const [what, job] of [["videos", settleMovies], ["lists", settleGroups], ["requests", settleLost], ["messages", forgetMessages], ["files", cleanMedia], ["uploads", cleanUploads]] as const)
    await job().catch((e: unknown) => console.warn(`AI apps, ${what}:`, e instanceof Error ? e.message : e));
}

/** Sync every connected Page, oldest first, until the time budget runs out. Safe to call repeatedly. */
export async function runScheduledWork(budgetMs = 240_000) {
  const started = Date.now();
  await recoverStuckUploads();
  // First-run bootstrap: email the super admin a set-password link once, while no owner account exists.
  // Sending runs here (not locally) because the Gmail app password is a sensitive Vercel variable.
  let ownerInvite: string | undefined;
  if (mailConfigured() && !(await one("SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND role = 'owner'", [FIRST_WORKSPACE]))) {
    try {
      ownerInvite = (await inviteOwner()).reason;
    } catch (e) {
      ownerInvite = `Owner invite failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  await q("DELETE FROM sessions WHERE expires_at < now()");
  await q("DELETE FROM login_attempts WHERE at < now() - interval '1 day'");
  await q("DELETE FROM invites WHERE expires_at < now() - interval '7 days'");
  await q("DELETE FROM usage_events WHERE at < now() - interval '30 days'");
  await cleanConnections();
  await cleanActions();
  // Storage clean-up: videos already on Facebook don't need the stored copy.
  const videosRemoved = await releasePostedVideos().catch((e) => {
    console.warn("Video clean-up failed:", e instanceof Error ? e.message : e);
    return 0;
  });
  // Motion videos: finish jobs whose webhook never came, and delete motion clips (real people) after 7 days.
  const motion = await motionCleanup().catch((e) => {
    console.warn("Motion clean-up failed:", e instanceof Error ? e.message : e);
    return null;
  });
  // Generate asset: clothes and background photos left from a closed drawer.
  const looseRefs = await dropOldLooseReferences().catch((e) => {
    console.warn("Reference clean-up failed:", e instanceof Error ? e.message : e);
    return 0;
  });
  // Instagram accounts: fresh names and follower counts, and rows for accounts that stayed out of reach are deleted.
  const instagram = await accountUpkeep().catch((e) => {
    console.warn("Instagram account check failed:", e instanceof Error ? e.message : e);
    return null;
  });
  // Every workspace's Pages; each is synced inside its own. Last, and with each attempt noted before it starts, so a Page
  // that takes too long or always fails goes to the back of the line and holds up nobody else's Pages or the clean-ups.
  const pages = await q<{ id: string; name: string }>("SELECT id, name FROM pages WHERE token_enc IS NOT NULL ORDER BY GREATEST(last_synced_at, sync_tried_at) NULLS FIRST");
  const results: { page: string; ok: boolean; message?: string }[] = [];
  for (const p of pages) {
    if (Date.now() - started > budgetMs) break;
    try {
      await q("UPDATE pages SET sync_tried_at = now() WHERE id = $1", [p.id]);
      await inPageWorkspace(p.id, () => syncPage(p.id));
      results.push({ page: p.name, ok: true });
    } catch (e) {
      results.push({ page: p.name, ok: false, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { ownerInvite, results, videosRemoved, motion, looseRefs, instagram };
}

/** `onRoute` hears every address the server answers, so a test can prove it tried them all. */
export async function buildApp(onRoute?: (r: { method: string; url: string }) => void): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: "info" }, bodyLimit: 1024 * 1024, trustProxy: config.trustProxy });
  if (onRoute) app.addHook("onRoute", (r) => [r.method].flat().forEach((method) => onRoute({ method, url: r.url })));

  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "same-origin");
    reply.header("cache-control", "no-store");
    // req.host reads X-Forwarded-Host only when the proxy is trusted (see TRUST_PROXY); otherwise the Host header.
    const host = req.host;
    // Cookies are SameSite=Lax; this blocks cross-site writes from other pages too.
    const origin = req.headers.origin;
    if (req.method !== "GET" && req.method !== "HEAD" && origin && !sameOrigin(origin, host)) {
      return reply.code(403).send({ error: "Cross-site request blocked." });
    }
    const path = req.url.split("?")[0]!;
    if (PUBLIC.has(path) || PUBLIC_PREFIXES.some((p) => path.startsWith(p))) return;
    req.user = await sessionUser(req);
    if (!req.user) return reply.code(401).send({ error: new AuthError("Sign in to continue.").message });
  });

  // After the body is read, so the context reaches the handler: reading a body would drop one set in onRequest.
  app.addHook("preValidation", openContext);

  app.get("/api/cron/sync", async (req, reply) => {
    if (!config.cronSecret || !sameSecret(req.headers.authorization, `Bearer ${config.cronSecret}`)) return reply.code(401).send({ error: "Unauthorized." });
    return await runScheduledWork();
  });
  /** Messages the Inbox assistant missed, runs that never finished, and Pages whose week is to be planned. Every 5 minutes (vercel.json). */
  app.get("/api/cron/automation", async (req, reply) => {
    if (!config.cronSecret || !sameSecret(req.headers.authorization, `Bearer ${config.cronSecret}`)) return reply.code(401).send({ error: "Unauthorized." });
    const planning = runDuePosts().catch((e) => {
      console.warn("Post automation failed:", e instanceof Error ? e.message : e);
      return null;
    });
    const upkeep = aiAppsUpkeep();
    try {
      return { ...(await sweep()), posts: await planning };
    } finally {
      await upkeep;
      await planning; // a failed sweep must not end the job halfway through a week
    }
  });

  /** Sends movies to YouTube in rounds, checks its connections, and drops files it no longer needs. Every 5 minutes (vercel.json). */
  app.get("/api/cron/youtube", async (req, reply) => {
    if (!config.cronSecret || !sameSecret(req.headers.authorization, `Bearer ${config.cronSecret}`)) return reply.code(401).send({ error: "Unauthorized." });
    const channels = await channelUpkeep().catch((e: unknown) => {
      console.warn("YouTube channel check failed:", e instanceof Error ? e.message : e);
      return null;
    });
    const comments = await youtubeCommentsRound().catch((e: unknown) => {
      console.warn("YouTube comments round failed:", e instanceof Error ? e.message : e);
      return null;
    });
    return { channels, comments, ...(await runUploads()) };
  });

  /** Posts approved Reels to Instagram in rounds, each at its time, and reads its comments. Every 5 minutes (vercel.json). */
  app.get("/api/cron/instagram", async (req, reply) => {
    if (!config.cronSecret || !sameSecret(req.headers.authorization, `Bearer ${config.cronSecret}`)) return reply.code(401).send({ error: "Unauthorized." });
    // Beside the posting, which may take the whole run: neither holds up the other.
    const comments = instagramCommentsRound().catch((e: unknown) => {
      console.warn("Instagram comments round failed:", e instanceof Error ? e.message : e);
      return null;
    });
    try {
      return { ...(await runPosts()), comments: await comments };
    } finally {
      await comments;
    }
  });

  /** Reads each Page's videos and posts on Facebook, YouTube and Instagram into one list, a Page about once an hour. Every 15 minutes (vercel.json); does nothing unless CONTENT_SYNC is on. */
  app.get("/api/cron/content", async (req, reply) => {
    if (!config.cronSecret || !sameSecret(req.headers.authorization, `Bearer ${config.cronSecret}`)) return reply.code(401).send({ error: "Unauthorized." });
    return await runContentSync();
  });

  await app.register(apiRoutes);
  await app.register(studioRoutes);
  await app.register(wardrobeRoutes);
  await app.register(ownPresetRoutes);
  await app.register(assetRoutes);
  await app.register(pageDataRoutes);
  await app.register(inboxRoutes);
  await app.register(automationRoutes);
  await app.register(motionRoutes);
  await app.register(spendRoutes);
  await app.register(calendarRoutes);
  await app.register(weekPlanRoutes);
  await app.register(thumbnailResultRoutes);
  await app.register(mcpRoutes);
  await app.register(aiConnectionRoutes);
  await app.register(youtubeRoutes);
  await app.register(instagramRoutes);
  await app.register(todoRoutes);
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "Not found." }));
  return app;
}
