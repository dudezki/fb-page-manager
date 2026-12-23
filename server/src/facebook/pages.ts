import { one, q, tx } from "../db.js";
import { currentWorkspace } from "../workspace.js";
import { decryptSecret, encryptSecret } from "../security.js";
import { GraphError, graphGet, TOKEN_REJECTED } from "./graph.js";

export interface Page {
  id: string;
  name: string;
  pictureUrl: string | null;
  captionRules: string[];
  connected: boolean;
  /** No token, or Facebook refused the one we have at the last sync. A new token clears it. */
  needsReconnect: boolean;
  tokenAddedAt: string | null;
  lastSyncedAt: string | null;
  syncError: string | null;
  followers: number | null;
}

const SELECT = `
  SELECT p.id, p.name, p.picture_url, p.caption_rules, p.token_enc IS NOT NULL AS connected, p.token_added_at,
         p.last_synced_at, p.sync_error,
         (SELECT value FROM page_daily d WHERE d.page_id = p.id AND d.metric = 'followers' ORDER BY day DESC LIMIT 1) AS followers
  FROM pages p`;

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);
const fromRow = (r: Record<string, unknown>): Page => ({
  id: r.id as string,
  name: r.name as string,
  pictureUrl: (r.picture_url as string) ?? null,
  captionRules: r.caption_rules as string[],
  connected: r.connected as boolean,
  needsReconnect: !r.connected || r.sync_error === TOKEN_REJECTED,
  tokenAddedAt: iso(r.token_added_at),
  lastSyncedAt: iso(r.last_synced_at),
  syncError: (r.sync_error as string) ?? null,
  followers: r.followers == null ? null : Number(r.followers),
});

/** The Pages of the open workspace. */
export const listPages = async (): Promise<Page[]> => (await q(`${SELECT} WHERE p.workspace_id = $1 ORDER BY p.name`, [currentWorkspace()])).map(fromRow);
/** A Page of the open workspace. Null for any other, also when it exists. */
export const getPage = async (id: string): Promise<Page | null> => {
  const r = await one(`${SELECT} WHERE p.id = $1 AND p.workspace_id = $2`, [id, currentWorkspace()]);
  return r ? fromRow(r) : null;
};

/** Server-side only. Never return this from a route. */
export async function getPageToken(pageId: string): Promise<string | null> {
  const r = await one<{ token_enc: string | null }>("SELECT token_enc FROM pages WHERE id = $1", [pageId]);
  return r?.token_enc ? decryptSecret(r.token_enc) : null;
}

export class ConnectError extends Error {}

/** A Page belongs to one workspace. Its token and history stay there, so nothing is written when any of these is held by another. */
async function assertFree(pages: PageInfo[]) {
  const taken = await q<{ id: string }>("SELECT id FROM pages WHERE id = ANY($1::text[]) AND workspace_id <> $2", [pages.map((p) => p.id), currentWorkspace()]);
  if (taken.length) throw new ConnectError(TAKEN);
}
const TAKEN = "This Page is already used in another workspace.";

interface PageInfo {
  id: string;
  name: string;
  followers_count?: number;
  picture?: { data?: { url?: string } };
}

async function savePage(info: PageInfo, token: string) {
  await tx(async (c) => {
    const saved = await c.query(
      `INSERT INTO pages (id, name, picture_url, token_enc, token_added_at, workspace_id) VALUES ($1, $2, $3, $4, now(), $5)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, picture_url = excluded.picture_url,
         token_enc = excluded.token_enc, token_added_at = now(), sync_error = NULL
       WHERE pages.workspace_id = excluded.workspace_id`,
      [info.id, info.name, info.picture?.data?.url ?? null, encryptSecret(token), currentWorkspace()],
    );
    if (!saved.rowCount) throw new ConnectError(TAKEN); // someone else connected it a moment ago
    if (typeof info.followers_count === "number") {
      await c.query(
        `INSERT INTO page_daily (page_id, day, metric, value) VALUES ($1, current_date, 'followers', $2)
         ON CONFLICT (page_id, day, metric) DO UPDATE SET value = excluded.value`,
        [info.id, info.followers_count],
      );
    }
  });
}

/**
 * Accepts a Page access token (preferred). If a user token is pasted instead, connects every Page
 * it manages using the Page tokens Facebook returns for them.
 */
export async function connectToken(rawToken: string): Promise<Page[]> {
  const token = rawToken.trim();
  if (!/^[A-Za-z0-9_\-|.]{20,}$/.test(token)) throw new ConnectError("That does not look like a Facebook access token.");
  const fail = (error: unknown): never => {
    if (error instanceof ConnectError) throw error;
    if (error instanceof GraphError) {
      if (error.isTokenProblem) throw new ConnectError("Facebook says this token is invalid or expired.");
      throw new ConnectError(error.friendly);
    }
    throw error;
  };

  // 1. Who is this token for? id and name exist on both Pages and users, so this can't fail on field names.
  let me: { id: string; name: string };
  try {
    me = await graphGet("me", token, { fields: "id,name" });
  } catch (error) {
    return fail(error);
  }

  // 2. A user token lists its Pages (with their own Page tokens) under me/accounts. A Page has no such edge.
  {
    try {
      const accounts = await graphGet<{ data: (PageInfo & { access_token?: string })[] }>("me/accounts", token, {
        fields: "id,name,access_token",
      });
      const pages = accounts.data.filter((p) => p.access_token);
      if (!pages.length) throw new ConnectError("This is a user token, but it manages no Pages (or lacks pages_show_list).");
      await assertFree(pages);
      for (const p of pages) await savePage(await withExtras(p, p.access_token!), p.access_token!);
      return Promise.all(pages.map(async (p) => (await getPage(p.id))!));
    } catch (error) {
      // "(#100) Tried accessing nonexisting field (accounts)" means the token belongs to a Page.
      if (!(error instanceof GraphError && error.code === 100 && /accounts/.test(error.message))) return fail(error);
    }
  }

  // 3. Page token: save it; follower count and picture are best-effort.
  await assertFree([me]);
  await savePage(await withExtras({ id: me.id, name: me.name }, token), token);
  return [(await getPage(me.id))!];
}

/**
 * The Page's profile picture at 400×400. Facebook's default is 50×50, which blurs anywhere it's shown larger
 * than a thumbnail. Its links expire, so the Page sync fetches it again.
 */
export const PAGE_PICTURE_FIELD = "picture.width(400).height(400)";

/** Adds follower count and picture when the token can read them; never fails the connect. */
async function withExtras(info: PageInfo, token: string): Promise<PageInfo> {
  const [followers, picture] = await Promise.allSettled([
    graphGet<{ followers_count?: number }>(info.id, token, { fields: "followers_count" }),
    graphGet<{ picture?: PageInfo["picture"] }>(info.id, token, { fields: PAGE_PICTURE_FIELD }),
  ]);
  return {
    ...info,
    followers_count: followers.status === "fulfilled" ? followers.value.followers_count : undefined,
    picture: picture.status === "fulfilled" ? picture.value.picture : undefined,
  };
}

/** Removes the token. Stats and history stay. */
export async function disconnectPage(id: string) {
  await q("UPDATE pages SET token_enc = NULL, token_added_at = NULL WHERE id = $1 AND workspace_id = $2", [id, currentWorkspace()]);
}

export async function setCaptionRules(id: string, rules: string[]) {
  await q("UPDATE pages SET caption_rules = $2 WHERE id = $1 AND workspace_id = $3", [id, JSON.stringify(rules), currentWorkspace()]);
}
