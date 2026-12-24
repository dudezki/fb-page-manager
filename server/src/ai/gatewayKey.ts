import { getVercelOidcToken } from "@vercel/functions/oidc";
import { one, q } from "../db.js";
import { currentWorkspace, mayUsePlatformKeys } from "../workspace.js";
import { decryptSecret, encryptSecret } from "../security.js";
import { workspaceKey } from "./workspaceKeys.js";

/**
 * How a call signs in to Vercel AI Gateway. In order:
 * 1. the Page's own key (Settings → a Page → AI Gateway key), stored encrypted like Page tokens;
 * 2. the workspace's key (`workspaceKeys.ts`);
 * 3. AI_GATEWAY_API_KEY, when set for the whole app;
 * 4. the short-lived token every Vercel deployment gets for itself (OIDC).
 * Only the first workspace may use 3 and 4; any other needs a key of its own.
 * A Page's key is found only from inside the workspace that holds the Page.
 */

/** The Page's own key, or null when it has none (or it can't be decrypted after TOKEN_ENCRYPTION_KEY changed). */
async function pageGatewayKey(pageId: string | null | undefined): Promise<string | null> {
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

/** The key somebody saved for this work: the Page's, else the workspace's. Null leaves the app's own sign-in, if it may be used. */
export async function savedGatewayKey(pageId?: string | null): Promise<string | null> {
  return (await pageGatewayKey(pageId)) ?? (await workspaceKey("gateway"));
}

/** A bearer token for AI Gateway for work done for this Page (or for the app when no Page is given). */
export async function gatewayToken(pageId?: string | null): Promise<string | null> {
  return (await savedGatewayKey(pageId)) ?? (await appGatewayToken());
}

export async function hasPageGatewayKey(pageId: string): Promise<boolean> {
  const r = await one<{ has: boolean }>("SELECT ai_gateway_key_enc IS NOT NULL AS has FROM pages WHERE id = $1 AND workspace_id = $2", [pageId, currentWorkspace()]);
  return !!r?.has;
}

/** Saves (or with null, removes) the Page's key. */
export async function setPageGatewayKey(pageId: string, key: string | null) {
  await q("UPDATE pages SET ai_gateway_key_enc = $2 WHERE id = $1 AND workspace_id = $3", [pageId, key ? encryptSecret(key) : null, currentWorkspace()]);
}
