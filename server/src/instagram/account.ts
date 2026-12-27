import { q, one, tx } from "../db.js";
import { graphGet, GraphError } from "../facebook/graph.js";
import { getPageToken } from "../facebook/pages.js";
import { dropInstagramComments } from "../inbox/store.js";
import { currentWorkspace, inWorkspace } from "../workspace.js";
import { InstagramError, instagramOpen, mustBeOpen } from "./access.js";

/**
 * A Page's Instagram account (docs/instagram.md). The account is the one linked to the Page on Facebook, read with the
 * Page's own token: there is no second sign-in and no second secret. This stage only reads.
 */

export interface InstagramAccount {
  id: string;
  username: string;
  name: string | null;
  pictureUrl: string | null;
  followers: number | null;
  /** Posts made through apps in the last 24 hours and the most Instagram allows; null when the token can't post. */
  posts: { used: number; limit: number } | null;
}
export interface LinkedAccount extends InstagramAccount {
  connectedAt: string;
  connectedBy: string | null;
  /** Instagram stopped answering for it, or the Page has no token: the Page must be reconnected. */
  needsReconnect: boolean;
  lostReason: string | null;
  /** "Are your movies made or changed with AI?" Null until answered. */
  aiGenerated: boolean | null;
  /** "Also post to Instagram" starts on for each new movie. */
  autoSync: boolean;
}

/** What asking Facebook for the Page's Instagram account can come to. */
export type Lookup =
  | { outcome: "found"; account: InstagramAccount }
  /** The Page answers, with no Instagram account: none is linked, or the token isn't allowed to see it. */
  | { outcome: "none" }
  /** Facebook names a missing permission. */
  | { outcome: "permission"; message: string }
  /** The Page's token is gone or refused. */
  | { outcome: "token" }
  | { outcome: "failed"; message: string };

const FIELDS = "instagram_business_account{id,username,name,profile_picture_url,followers_count}";
interface GraphAccount { id: string; username?: string; name?: string; profile_picture_url?: string; followers_count?: number }

const whole = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null);

/** Today's count, best effort: it needs instagram_content_publish, which reading the account doesn't. */
async function postsToday(igId: string, token: string): Promise<InstagramAccount["posts"]> {
  try {
    const r = await graphGet<{ data?: { quota_usage?: number; config?: { quota_total?: number } }[] }>(`${igId}/content_publishing_limit`, token, { fields: "quota_usage,config" });
    const used = whole(r.data?.[0]?.quota_usage);
    const limit = whole(r.data?.[0]?.config?.quota_total);
    return used === null || limit === null ? null : { used, limit };
  } catch {
    return null;
  }
}

/** Asks Facebook which Instagram account is linked to the Page. Stores nothing. */
export async function lookUp(pageId: string): Promise<Lookup> {
  const token = await getPageToken(pageId);
  if (!token) return { outcome: "token" };
  let found: GraphAccount | undefined;
  try {
    found = (await graphGet<{ instagram_business_account?: GraphAccount }>(pageId, token, { fields: FIELDS })).instagram_business_account;
  } catch (error) {
    if (!(error instanceof GraphError)) return { outcome: "failed", message: "Facebook didn't answer. Try again in a moment." };
    if (error.isTokenProblem) return { outcome: "token" };
    if (error.isPermission || (error.code === 100 && /instagram|permission/i.test(error.message))) return { outcome: "permission", message: error.message };
    return { outcome: "failed", message: error.friendly };
  }
  if (!found?.id || !found.username) return { outcome: "none" };
  return {
    outcome: "found",
    account: { id: found.id, username: found.username, name: found.name ?? null, pictureUrl: found.profile_picture_url ?? null, followers: whole(found.followers_count), posts: await postsToday(found.id, token) },
  };
}

interface Row {
  page_id: string; ig_id: string; username: string; name: string | null; picture_url: string | null; followers: number | null; posts_used: number | null; posts_limit: number | null;
  connected_at: Date; connected_by: string | null; lost_at: Date | null; lost_reason: string | null; no_token: boolean; ai_generated: boolean | null; auto_sync: boolean;
}
const SELECT = `SELECT a.page_id, a.ig_id, a.username, a.name, a.picture_url, a.followers, a.posts_used, a.posts_limit, a.connected_at, u.name AS connected_by, a.lost_at, a.lost_reason, a.ai_generated, a.auto_sync, p.token_enc IS NULL AS no_token
  FROM instagram_accounts a JOIN pages p ON p.id = a.page_id LEFT JOIN users u ON u.id = a.connected_by`;
const linked = (r: Row): LinkedAccount => ({
  id: r.ig_id, username: r.username, name: r.name, pictureUrl: r.picture_url, followers: r.followers,
  posts: r.posts_used === null || r.posts_limit === null ? null : { used: r.posts_used, limit: r.posts_limit },
  connectedAt: new Date(r.connected_at).toISOString(), connectedBy: r.connected_by,
  needsReconnect: !!r.lost_at || r.no_token, lostReason: r.no_token ? "This Page has no token." : r.lost_reason,
  aiGenerated: r.ai_generated, autoSync: r.auto_sync,
});

export async function getAccount(pageId: string): Promise<LinkedAccount | null> {
  const r = await one<Row>(`${SELECT} WHERE a.page_id = $1 AND a.workspace_id = $2`, [pageId, currentWorkspace()]);
  return r ? linked(r) : null;
}

export interface PageInstagram { id: string; username: string; followers: number | null; needsReconnect: boolean; aiGenerated: boolean | null; autoSync: boolean }
/** Each Page's account in this workspace, for the Page switcher. */
export async function accountsByPage(): Promise<Map<string, PageInstagram>> {
  if (!instagramOpen()) return new Map();
  const rows = await q<Row>(`${SELECT} WHERE a.workspace_id = $1`, [currentWorkspace()]);
  return new Map(rows.map((r) => [r.page_id, { id: r.ig_id, username: r.username, followers: r.followers, needsReconnect: !!r.lost_at || r.no_token, aiGenerated: r.ai_generated, autoSync: r.auto_sync }]));
}

export class LinkError extends Error {}

/**
 * Links the account the person was shown. Facebook is asked again, so what is stored is what Facebook says now, and an
 * id that isn't this Page's account links nothing.
 */
export async function link(userId: string, pageId: string, igId: string): Promise<void> {
  const found = await lookUp(pageId);
  if (found.outcome !== "found" || found.account.id !== igId) throw new LinkError("This Page's Instagram account changed. Check again.");
  const a = found.account;
  const before = await one<{ ig_id: string }>("SELECT ig_id FROM instagram_accounts WHERE page_id = $1", [pageId]);
  const taken = await one("SELECT 1 FROM instagram_accounts WHERE ig_id = $1 AND page_id <> $2", [a.id, pageId]);
  if (taken) throw new LinkError("This Instagram account is already connected to another Page. Disconnect it there first.");
  await q(
    `INSERT INTO instagram_accounts (workspace_id, page_id, ig_id, username, name, picture_url, followers, posts_used, posts_limit, connected_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (page_id) DO UPDATE SET ig_id = EXCLUDED.ig_id, username = EXCLUDED.username, name = EXCLUDED.name, picture_url = EXCLUDED.picture_url, followers = EXCLUDED.followers,
       posts_used = EXCLUDED.posts_used, posts_limit = EXCLUDED.posts_limit, connected_by = EXCLUDED.connected_by, connected_at = now(), checked_at = now(), tried_at = now(), lost_at = NULL, lost_reason = NULL,
       -- The answers were about the account they were given for.
       ai_generated = CASE WHEN instagram_accounts.ig_id = EXCLUDED.ig_id THEN instagram_accounts.ai_generated END,
       auto_sync = instagram_accounts.auto_sync AND instagram_accounts.ig_id = EXCLUDED.ig_id,
       auto_consent = CASE WHEN instagram_accounts.ig_id = EXCLUDED.ig_id THEN instagram_accounts.auto_consent END,
       comments_started_at = 'epoch', comments_error = NULL, comments_allowed = NULL, comments_seen = '{}',
       comments_synced_at = CASE WHEN instagram_accounts.ig_id = EXCLUDED.ig_id THEN instagram_accounts.comments_synced_at END`,
    [currentWorkspace(), pageId, a.id, a.username, a.name, a.pictureUrl, a.followers, a.posts?.used ?? null, a.posts?.limit ?? null, userId],
  );
  // Another account's comments go with it.
  if (before && before.ig_id !== a.id) await dropInstagramComments([pageId]);
}

/** The answer about AI, and automatic sync. It only fills in the next movies; each post still needs its own yes. */
export async function saveSettings(userId: string, pageId: string, igId: string, s: { aiGenerated: boolean; autoSync: boolean }): Promise<void> {
  if (s.autoSync) mustBeOpen();
  const consent = s.autoSync ? JSON.stringify({ by: userId, at: new Date().toISOString(), accountId: igId, aiGenerated: s.aiGenerated }) : null;
  const saved = await q(
    `UPDATE instagram_accounts a SET ai_generated = $4, auto_sync = $5, auto_consent = $6 FROM pages p
     WHERE p.id = a.page_id AND a.page_id = $1 AND a.workspace_id = $2 AND a.ig_id = $3 AND (NOT $5 OR (a.lost_at IS NULL AND p.token_enc IS NOT NULL)) RETURNING a.id`,
    [pageId, currentWorkspace(), igId, s.aiGenerated, s.autoSync, consent],
  );
  if (!saved.length) throw new InstagramError("This account isn't connected any more. Reload the page.", 409);
}

/** Deletes everything stored about the Page's account, its comments in the Inbox included. Nothing changes on Instagram. */
export async function unlink(pageId: string): Promise<void> {
  await tx(async (c) => {
    const r = await c.query("DELETE FROM instagram_accounts WHERE page_id = $1 AND workspace_id = $2", [pageId, currentWorkspace()]);
    if (r.rowCount) await dropInstagramComments([pageId], (sql, values) => c.query(sql, values));
  });
}

const NOT_LINKED = "The Page no longer has this Instagram account linked on Facebook.";
const NO_ACCESS = "The Page's token can no longer read Instagram.";
const REFUSED = "Facebook refused the Page's token.";

/**
 * Reads a linked account again and stores what Facebook says: its details, or why it can't be reached. A read that only
 * failed (Facebook down, a rate limit) changes nothing.
 */
export async function refresh(pageId: string): Promise<Lookup> {
  const row = await one<{ ig_id: string }>("SELECT ig_id FROM instagram_accounts WHERE page_id = $1 AND workspace_id = $2", [pageId, currentWorkspace()]);
  const found = await lookUp(pageId);
  if (!row) return found;
  await q("UPDATE instagram_accounts SET tried_at = now() WHERE page_id = $1", [pageId]);
  if (found.outcome === "failed") return found;
  const lost = found.outcome === "found" ? (found.account.id === row.ig_id ? null : "Another Instagram account is linked to the Page now. Disconnect, then connect it.") : found.outcome === "none" ? NOT_LINKED : found.outcome === "permission" ? NO_ACCESS : REFUSED;
  if (lost) await q("UPDATE instagram_accounts SET lost_at = COALESCE(lost_at, now()), lost_reason = $2 WHERE page_id = $1", [pageId, lost]);
  else if (found.outcome === "found") {
    const a = found.account;
    await q(
      "UPDATE instagram_accounts SET username = $2, name = $3, picture_url = $4, followers = $5, posts_used = $6, posts_limit = $7, checked_at = now(), lost_at = NULL, lost_reason = NULL WHERE page_id = $1",
      [pageId, a.username, a.name, a.pictureUrl, a.followers, a.posts?.used ?? null, a.posts?.limit ?? null],
    );
  }
  return found;
}

/** Days an account that can't be reached is kept before its row is deleted. */
export const KEEP_LOST_DAYS = 29;

/**
 * The daily round, over every workspace: refreshes the accounts checked longest ago, and deletes those that could not be
 * reached for KEEP_LOST_DAYS. Deleting never waits for the switch; refreshing does.
 */
export async function accountUpkeep(limit = 20) {
  const gone = await q<{ page_id: string }>("DELETE FROM instagram_accounts WHERE lost_at < now() - make_interval(days => $1) RETURNING page_id", [KEEP_LOST_DAYS]);
  if (gone.length) await dropInstagramComments(gone.map((r) => r.page_id));
  const due = await q<{ page_id: string; workspace_id: string }>(
    "SELECT a.page_id, a.workspace_id FROM instagram_accounts a JOIN pages p ON p.id = a.page_id WHERE p.token_enc IS NOT NULL AND a.tried_at < now() - interval '20 hours' ORDER BY a.tried_at LIMIT $1",
    [limit],
  );
  let checked = 0;
  for (const d of due) {
    await inWorkspace(d.workspace_id, async () => {
      if (!instagramOpen()) return;
      await refresh(d.page_id);
      checked++;
    });
  }
  return { checked, dropped: gone.length };
}
