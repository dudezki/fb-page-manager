import { getVercelOidcToken } from "@vercel/functions/oidc";
import { one, q } from "../db.js";
import { currentWorkspace, mayUsePlatformKeys } from "../workspace.js";
import { decryptSecret, encryptSecret } from "../security.js";

/**
 * How a call signs in to Vercel AI Gateway. In order:
 * 1. the Page's own key (Settings → a Page → AI Gateway key), stored encrypted like Page tokens;
 * 2. AI_GATEWAY_API_KEY, when set for the whole app;
 * 3. the short-lived token every Vercel deployment gets for itself (OIDC).
 * Only the first workspace may use 2 and 3; a Page in any other needs its own key.
 * A Page's key is found only from inside the workspace that holds the Page.
 */

const GATEWAY = "https://ai-gateway.vercel.sh/v1";

/** The Page's own key, or null when it has none (or it can't be decrypted after TOKEN_ENCRYPTION_KEY changed). */
export async function pageGatewayKey(pageId: string | null | undefined): Promise<string | null> {
  if (!pageId) return null;
  const r = await one<{ enc: string | null }>("SELECT ai_gateway_key_enc AS enc FROM pages WHERE id = $1 AND workspace_id = $2", [pageId, currentWorkspace()]);
  if (!r?.enc) return null;
  try {
    return decryptSecret(r.enc);
  } catch {
    return null;
  }
}

/** The key the app would use without one of its own: AI_GATEWAY_API_KEY, else the deployment's token. Null when neither exists. */
async function appGatewayToken(): Promise<string | null> {
  if (!mayUsePlatformKeys()) return null;
  if (process.env.AI_GATEWAY_API_KEY) return process.env.AI_GATEWAY_API_KEY;
  try {
    return await getVercelOidcToken();
  } catch {
    return null;
  }
}

/** A bearer token for AI Gateway for work done for this Page (or for the app when no Page is given). */
export async function gatewayToken(pageId?: string | null): Promise<string | null> {
  return (await pageGatewayKey(pageId)) ?? (await appGatewayToken());
}

export async function hasPageGatewayKey(pageId: string): Promise<boolean> {
  const r = await one<{ has: boolean }>("SELECT ai_gateway_key_enc IS NOT NULL AS has FROM pages WHERE id = $1 AND workspace_id = $2", [pageId, currentWorkspace()]);
  return !!r?.has;
}

/** Saves (or with null, removes) the Page's key. */
export async function setPageGatewayKey(pageId: string, key: string | null) {
  await q("UPDATE pages SET ai_gateway_key_enc = $2 WHERE id = $1 AND workspace_id = $3", [pageId, key ? encryptSecret(key) : null, currentWorkspace()]);
}

/** Whether AI Gateway accepts the key. Reads the key's credit balance, which costs nothing. */
export async function checkGatewayKey(key: string): Promise<"ok" | "rejected" | "unreachable"> {
  try {
    const res = await fetch(`${GATEWAY}/credits`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
    if (res.status === 401 || res.status === 403) return "rejected";
    return res.ok ? "ok" : "unreachable";
  } catch {
    return "unreachable";
  }
}
