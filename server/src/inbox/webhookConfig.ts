import { one, q } from "../db.js";
import { decryptSecret, encryptSecret, randomToken } from "../security.js";

/**
 * Each Page can belong to its own Meta app, so each Page has its own webhook URL (/api/webhooks/meta/<page id>),
 * its own verify token (made here) and its own app secret (pasted by the owner, stored encrypted like Page tokens).
 */
export interface WebhookSetup {
  verifyToken: string;
  hasAppSecret: boolean;
}

/** The Page's webhook setup; makes its verify token the first time. Null when the Page doesn't exist. */
export async function webhookSetup(pageId: string): Promise<WebhookSetup | null> {
  const r = await one<{ token: string | null; has: boolean }>(
    `UPDATE pages SET webhook_verify_token = COALESCE(webhook_verify_token, $2) WHERE id = $1
     RETURNING webhook_verify_token AS token, meta_app_secret_enc IS NOT NULL AS has`,
    [pageId, randomToken(24)],
  );
  return r ? { verifyToken: r.token!, hasAppSecret: r.has } : null;
}

/** Saves (or with null, removes) the Meta app secret for this Page. */
export async function setAppSecret(pageId: string, secret: string | null) {
  await q("UPDATE pages SET meta_app_secret_enc = $2 WHERE id = $1", [pageId, secret ? encryptSecret(secret) : null]);
}

/** What the public webhook needs for one Page. Never sent to the browser. */
export async function webhookSecrets(pageId: string): Promise<{ verifyToken: string | null; appSecret: string | null } | null> {
  const r = await one<{ token: string | null; enc: string | null }>("SELECT webhook_verify_token AS token, meta_app_secret_enc AS enc FROM pages WHERE id = $1", [pageId]);
  if (!r) return null;
  let appSecret: string | null = null;
  try {
    appSecret = r.enc ? decryptSecret(r.enc) : null;
  } catch {
    appSecret = null; // TOKEN_ENCRYPTION_KEY changed: the secret must be pasted again
  }
  return { verifyToken: r.token, appSecret };
}
