import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** Project root, used only for local development (.env lives here). */
export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const envFile = path.join(PROJECT_ROOT, ".env");
if (!process.env.VERCEL && fs.existsSync(envFile)) process.loadEnvFile(envFile);

const Env = z.object({
  // Public address of the app, used in invite links, e.g. https://page-manager.vercel.app
  APP_URL: z.string().url().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(4310),
  // Set to "true" only when the app runs behind a reverse proxy you control that overwrites X-Forwarded-For
  // and X-Forwarded-Host. Otherwise those headers come from the visitor and can't be believed. Vercel is trusted automatically.
  TRUST_PROXY: z.enum(["true", "false"]).default("false"),

  DATABASE_URL: z.string().min(1, "DATABASE_URL is required (Neon Postgres)"),
  // Private Cloudflare R2 bucket for movie and thumbnail uploads (see DEPLOY.md).
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  R2_ENDPOINT: z.string().url().optional(),

  // First super admin. Created by `npm run owner:invite`. No default: each deployment names its own owner.
  OWNER_EMAIL: z.string().email().optional(),

  // Invite and reset emails through the shared Gmail account (Google app password, not the account password).
  GMAIL_USER: z.string().email().optional(),
  GMAIL_APP_PASSWORD: z.string().optional(),

  // 32-byte key (base64) that encrypts Facebook Page tokens at rest.
  TOKEN_ENCRYPTION_KEY: z.string().min(40, "TOKEN_ENCRYPTION_KEY must be 32 random bytes, base64"),
  // Vercel sends this as a bearer token to the cron endpoint.
  CRON_SECRET: z.string().optional(),

  FB_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/, "Use a version like v27.0").default("v27.0"),

  // The live connection for comment and message counts. "off" falls back to a check every 15 seconds.
  LIVE_SOCKET: z.enum(["on", "off"]).default("on"),
  // Whether a Page's Inbox assistant may be switched On, which sends replies to customers by itself. Off until a message
  // from a Facebook account with no role on the Meta app has been received and answered (docs/inbox-automation-plan.md).
  AUTOMATIC_SENDING: z.enum(["on", "off"]).default("off"),
  // Hosts of the AI apps that may ask to be connected (Settings > AI Integrations), separated by commas.
  AI_CLIENT_HOSTS: z.string().default("chatgpt.com,claude.ai"),
  // Google web client that connects a Page's YouTube channel (docs/youtube.md). Without both, YouTube stays hidden.
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  // Whether channels can be connected and videos sent to YouTube. "off" stops both at once; disconnecting always works.
  YOUTUBE_SYNC: z.enum(["on", "off"]).default("off"),
  // What a channel is asked to allow at Google. "basic": upload and read. "full" also asks to change and delete videos,
  // read and answer comments, and read analytics; switch to it only once Google's Data Access list and the privacy
  // page say so (docs/youtube.md). Channels connected before keep what they gave until they are reconnected.
  YOUTUBE_ACCESS: z.enum(["basic", "full"]).default("basic"),
  // The workspaces that may use YouTube: ids separated by commas, or "all". Empty means none.
  YOUTUBE_WORKSPACES: z.string().default(""),
  // This app's own privacy policy and terms (https), shown where a channel is connected. Without both, YouTube stays hidden.
  PRIVACY_URL: z.string().default(""),
  TERMS_URL: z.string().default(""),
  // Whether a Page's Instagram account can be looked up and linked (docs/instagram.md). It also needs PRIVACY_URL and
  // TERMS_URL. "off" stops both at once; disconnecting always works.
  INSTAGRAM_SYNC: z.enum(["on", "off"]).default("off"),
  // The workspaces that may use Instagram: ids separated by commas, or "all". Empty means none.
  INSTAGRAM_WORKSPACES: z.string().default(""),
  // Whether the hourly job reads each Page's videos and posts from Facebook, YouTube and Instagram and keeps them as one
  // list (docs/content-items.md). The privacy page must say so before this is switched on.
  CONTENT_SYNC: z.enum(["on", "off"]).default("off"),
  AI_PROVIDER: z.enum(["anthropic", "ollama", "gateway"]).default("anthropic"),
  // Vercel AI Gateway model for text, as "creator/model". On Vercel the Gateway signs in by itself;
  // elsewhere it needs AI_GATEWAY_API_KEY.
  AI_GATEWAY_MODEL: z.string().default("anthropic/claude-haiku-5-5"),
  ANTHROPIC_GENERAL_API_KEY: z.string().default(""),
  ANTHROPIC_MODEL: z.string().default("claude-haiku-5-5"),
  OLLAMA_API_KEY: z.string().default(""),
  OLLAMA_URL: z.string().url().optional(),
  OLLAMA_MODEL: z.string().default(""),
});

const parsed = Env.safeParse(process.env);
if (!parsed.success) {
  const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
  throw new Error(`Invalid configuration:\n${msg}`);
}
const env = parsed.data;

/** A mistyped setting closes YouTube (or Instagram) instead of stopping the whole app, and says so in the log. */
function youtubeWorkspaces(list: string, setting = "YOUTUBE_WORKSPACES"): "all" | string[] {
  const names = list.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
  if (names.length === 1 && names[0] === "all") return "all";
  const ids = names.filter((w) => z.guid().safeParse(w).success);
  if (ids.length < names.length) console.warn(`${setting}: ignored what isn't a workspace id.`);
  return ids;
}
const httpsAddress = (s: string) => (URL.parse(s.trim())?.protocol === "https:" ? s.trim() : "");
const policies = { privacy: httpsAddress(env.PRIVACY_URL), terms: httpsAddress(env.TERMS_URL) };

const key = Buffer.from(env.TOKEN_ENCRYPTION_KEY, "base64");
if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes.");

export const config = {
  appUrl: (env.APP_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:5173`)).replace(/\/$/, ""),
  port: env.PORT,
  isVercel: !!process.env.VERCEL,
  trustProxy: !!process.env.VERCEL || env.TRUST_PROXY === "true",
  databaseUrl: env.DATABASE_URL,
  ownerEmail: env.OWNER_EMAIL?.toLowerCase(),
  mail: { user: env.GMAIL_USER, appPassword: env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "") },
  tokenKey: key,
  cronSecret: env.CRON_SECRET,
  liveSocket: env.LIVE_SOCKET === "on",
  automaticSending: env.AUTOMATIC_SENDING === "on",
  aiClientHosts: env.AI_CLIENT_HOSTS.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
  youtube: {
    clientId: env.GOOGLE_CLIENT_ID.trim(),
    clientSecret: env.GOOGLE_CLIENT_SECRET.trim(),
    /** Everything is set up. Whether a workspace may use it is for youtube/access.ts to say. */
    on: env.YOUTUBE_SYNC === "on" && !!env.GOOGLE_CLIENT_ID.trim() && !!env.GOOGLE_CLIENT_SECRET.trim() && !!policies.privacy && !!policies.terms,
    workspaces: youtubeWorkspaces(env.YOUTUBE_WORKSPACES),
    /** Connecting also asks for the wider access. */
    fullAccess: env.YOUTUBE_ACCESS === "full",
    policies,
  },
  instagram: {
    /** Everything is set up. Whether a workspace may use it is for instagram/access.ts to say. */
    on: env.INSTAGRAM_SYNC === "on" && !!policies.privacy && !!policies.terms,
    workspaces: youtubeWorkspaces(env.INSTAGRAM_WORKSPACES, "INSTAGRAM_WORKSPACES"),
    policies,
  },
  contentSync: env.CONTENT_SYNC === "on",
  facebook: { graphVersion: env.FB_GRAPH_VERSION },
  ai: {
    defaultProvider: env.AI_PROVIDER,
    anthropicModel: env.ANTHROPIC_MODEL,
    anthropicApiKey: env.ANTHROPIC_GENERAL_API_KEY || undefined,
    ollamaApiKey: env.OLLAMA_API_KEY || undefined,
    /** Someone named the Ollama server, so it is meant to be used even without a key. */
    ollamaUrlSet: !!env.OLLAMA_URL,
    ollamaUrl: (env.OLLAMA_URL ?? (env.OLLAMA_API_KEY ? "https://ollama.com" : "http://127.0.0.1:11434")).replace(/\/$/, ""),
    ollamaModel: env.OLLAMA_MODEL,
    gatewayModel: env.AI_GATEWAY_MODEL,
  },
} as const;
