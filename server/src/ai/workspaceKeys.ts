import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { decryptSecret, encryptSecret } from "../security.js";
import { currentWorkspace, mayUsePlatformKeys } from "../workspace.js";

/**
 * A workspace's own AI provider keys (Settings, super admin only). They come before the app's keys, which serve only the
 * first workspace. A saved key never leaves the server again: the browser gets its last 4 characters.
 */

export const AI_PROVIDERS = ["gateway", "anthropic", "ollama"] as const;
export type AiProviderId = (typeof AI_PROVIDERS)[number];

/** Where a workspace's own Ollama key works. The app's OLLAMA_URL may be a private server, so it is never used with one. */
export const OLLAMA_CLOUD = "https://ollama.com";

/** This workspace's own key, or null when it has none (or it can't be decrypted after TOKEN_ENCRYPTION_KEY changed). */
export async function workspaceKey(provider: AiProviderId): Promise<string | null> {
  const r = await one<{ enc: string }>("SELECT key_enc AS enc FROM workspace_ai_keys WHERE workspace_id = $1 AND provider = $2", [currentWorkspace(), provider]);
  if (!r) return null;
  try {
    return decryptSecret(r.enc);
  } catch {
    return null;
  }
}

/** Whether the app itself can reach a provider, for the first workspace. */
const APP_HAS: Record<AiProviderId, () => boolean> = {
  gateway: () => !!process.env.AI_GATEWAY_API_KEY || config.isVercel,
  anthropic: () => !!(config.ai.anthropicApiKey || process.env.ANTHROPIC_API_KEY),
  // Without a key it is a server of one's own: the one OLLAMA_URL names, or the local default, which Vercel can't reach.
  ollama: () => !!config.ai.ollamaApiKey || config.ai.ollamaUrlSet || !config.isVercel,
};

export interface AiKeyInfo {
  provider: AiProviderId;
  /** Whose key is used: the workspace's, the app's (first workspace only), or none, which means this provider is off. */
  source: "workspace" | "app" | null;
  last4: string | null;
  /** Whether the app's own key takes over when the workspace's is removed. */
  fallback: boolean;
}

export async function aiKeys(): Promise<AiKeyInfo[]> {
  const rows = await q<{ provider: AiProviderId; last4: string }>("SELECT provider, last4 FROM workspace_ai_keys WHERE workspace_id = $1", [currentWorkspace()]);
  return AI_PROVIDERS.map((provider) => {
    const own = rows.find((r) => r.provider === provider);
    const fallback = mayUsePlatformKeys() && APP_HAS[provider]();
    return { provider, source: own ? "workspace" : fallback ? "app" : null, last4: own?.last4 ?? null, fallback };
  });
}

/** Saves (or with null, removes) this workspace's key. */
export async function setWorkspaceKey(provider: AiProviderId, key: string | null): Promise<void> {
  if (!key) await q("DELETE FROM workspace_ai_keys WHERE workspace_id = $1 AND provider = $2", [currentWorkspace(), provider]);
  else
    await q(
      `INSERT INTO workspace_ai_keys (workspace_id, provider, key_enc, last4) VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, provider) DO UPDATE SET key_enc = excluded.key_enc, last4 = excluded.last4, updated_at = now()`,
      [currentWorkspace(), provider, encryptSecret(key), key.slice(-4)],
    );
}

export type KeyCheck = "ok" | "rejected" | "unreachable";
const fromStatus = (status: number, ok: boolean): KeyCheck => (status === 401 || status === 403 ? "rejected" : ok ? "ok" : "unreachable");

/** Asks the provider whether it accepts the key, without running a model, so it costs nothing. */
export async function checkKey(provider: AiProviderId, key: string, stop?: AbortSignal): Promise<KeyCheck> {
  const signal = stop ? AbortSignal.any([AbortSignal.timeout(8000), stop]) : AbortSignal.timeout(8000);
  try {
    if (provider === "anthropic") {
      await new Anthropic({ apiKey: key, maxRetries: 0 }).models.list({ limit: 1 }, { signal });
      return "ok";
    }
    if (provider === "gateway") {
      const res = await fetch("https://ai-gateway.vercel.sh/v1/credits", { headers: { authorization: `Bearer ${key}` }, signal });
      return fromStatus(res.status, res.ok);
    }
    // Ollama lists its models to anyone, so the chat address is asked for a model that doesn't exist: a wrong key gets 401,
    // a good one is told there is no such model.
    const res = await fetch(`${OLLAMA_CLOUD}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: "page-manager-key-check", messages: [], stream: false }),
      signal,
    });
    return fromStatus(res.status, res.ok || res.status === 400 || res.status === 404);
  } catch (e) {
    return e instanceof Anthropic.APIError && e.status ? fromStatus(e.status, false) : "unreachable";
  }
}
