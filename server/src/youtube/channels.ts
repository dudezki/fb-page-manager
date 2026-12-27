import type { User } from "../auth.js";
import { config } from "../config.js";
import { one, q, tx } from "../db.js";
import { getPage } from "../facebook/pages.js";
import { dropYouTubeNotes } from "../inbox/store.js";
import { decryptSecret, encryptSecret, randomToken, sha256 } from "../security.js";
import { currentWorkspace, inWorkspace } from "../workspace.js";
import { mustBeOpen, youtubeOpen } from "./access.js";
import { accessOf, askedScopes, consentUrl, exchangeCode, freshAccess, giveBack, GoogleError, ownChannel, YOUTUBE_SCOPES, YouTubeError, type Channel, type ChannelAccess, type ChannelNow } from "./google.js";

/**
 * A Page's YouTube channel: connecting it, its defaults and automatic sync, and letting it go. Super admin only (the
 * routes check). Every read and write here is limited to the open workspace, except the upkeep at the end.
 */

export type Visibility = "private" | "unlisted" | "public";
export interface TwinSettings {
  visibility: Visibility;
  /** Null until the person answers. */
  madeForKids: boolean | null;
  syntheticMedia: boolean | null;
  autoSync: boolean;
}
export interface Twin extends TwinSettings, Channel {
  connectedAt: string;
  /** Google no longer accepts the permission. Uploads wait; the stored data goes after a week. */
  needsReconnect: boolean;
  /** What the channel allowed beyond uploading and reading. */
  access: ChannelAccess;
  /** Connecting again would ask Google for something this channel hasn't given. */
  canGiveMore: boolean;
}

const ATTEMPT_MINUTES = 10;
/** A lost connection's data is kept this long for a reconnect. Google allows 30 days. */
const KEEP_LOST_DAYS = 7;
/** Google wants stored channel details confirmed or deleted within 30 days. */
const MAX_UNCHECKED_DAYS = 29;

interface Row {
  id: string;
  channel_id: string;
  title: string;
  handle: string | null;
  picture_url: string | null;
  refresh_token_enc: string | null;
  visibility: Visibility;
  made_for_kids: boolean | null;
  synthetic_media: boolean | null;
  auto_sync: boolean;
  connected_at: Date;
  scopes: string[];
}
const twinRow = (pageId: string) => one<Row>("SELECT * FROM youtube_channels WHERE page_id = $1 AND workspace_id = $2", [pageId, currentWorkspace()]);

export async function getTwin(pageId: string): Promise<(Twin & { ref: string }) | null> {
  const r = await twinRow(pageId);
  return (
    r && {
      ref: r.id,
      id: r.channel_id,
      title: r.title,
      handle: r.handle,
      picture: r.picture_url,
      visibility: r.visibility,
      madeForKids: r.made_for_kids,
      syntheticMedia: r.synthetic_media,
      autoSync: r.auto_sync,
      connectedAt: r.connected_at.toISOString(),
      needsReconnect: !r.refresh_token_enc,
      access: accessOf(r.scopes),
      canGiveMore: askedScopes().some((s) => !(YOUTUBE_SCOPES as readonly string[]).includes(s) && !r.scopes.includes(s)),
    }
  );
}

/**
 * The workspace's other Pages with a working channel. Google withdraws an account's whole permission at once, so
 * disconnecting this Page also cuts off any of them whose channel is under the same Google account.
 */
export const otherConnectedPages = async (pageId: string) =>
  (await q<{ name: string }>("SELECT p.name FROM youtube_channels c JOIN pages p ON p.id = c.page_id WHERE c.workspace_id = $1 AND c.page_id <> $2 AND c.refresh_token_enc IS NOT NULL ORDER BY p.name", [currentWorkspace(), pageId])).map((p) => p.name);

export interface PageChannel {
  id: string;
  title: string;
  handle: string | null;
  needsReconnect: boolean;
  /** The channel gave the analytics permission, so Home shows its last 28 days. */
  analytics: boolean;
  /** As of the last daily check. Null when the channel hides its count, or it hasn't been checked yet. */
  subscribers: number | null;
}
/** Each Page's channel in this workspace, for the Page switcher: its name, handle, subscribers and whether it must be reconnected. */
export async function channelsByPage(): Promise<Map<string, PageChannel>> {
  if (!youtubeOpen()) return new Map();
  const rows = await q<{ page_id: string; channel_id: string; title: string; handle: string | null; lost: boolean; subscribers: number | null; scopes: string[] }>(
    "SELECT page_id, channel_id, title, handle, refresh_token_enc IS NULL AS lost, subscribers, scopes FROM youtube_channels WHERE workspace_id = $1",
    [currentWorkspace()],
  );
  return new Map(rows.map((r) => [r.page_id, { id: r.channel_id, title: r.title, handle: r.handle, needsReconnect: r.lost, subscribers: r.subscribers, analytics: accessOf(r.scopes).analytics }]));
}

/** Null when the token was stored under an earlier TOKEN_ENCRYPTION_KEY: as good as lost. */
function readToken(enc: string): string | null {
  try {
    return decryptSecret(enc);
  } catch {
    return null;
  }
}

const CHANNEL_TAKEN = "This channel is already connected to another Page. Disconnect it there first.";

// ---- Connecting ------------------------------------------------------------------------------

/** Google's address to send the person to. What comes back is only accepted from the same person, once, within 10 minutes. */
export async function startConnect(user: User, pageId: string): Promise<string> {
  mustBeOpen();
  await dropAttempts(user.id, pageId);
  const [state, verifier] = [randomToken(), randomToken(48)];
  await q(
    `INSERT INTO youtube_connect_attempts (state_hash, verifier_enc, user_id, workspace_id, page_id, expires_at) VALUES ($1, $2, $3, $4, $5, now() + ${ATTEMPT_MINUTES} * interval '1 minute')`,
    [sha256(state), encryptSecret(verifier), user.id, currentWorkspace(), pageId],
  );
  return consentUrl(state, verifier);
}

export type ConnectOutcome = "confirm" | "denied" | "permissions" | "no-channel" | "failed" | "expired";
/** Google sent the person back. The channel found is kept aside until they confirm it; nothing is linked here. */
export async function finishConnect(user: User, back: { state?: string; code?: string; error?: string }): Promise<{ pageId: string | null; outcome: ConnectOutcome }> {
  const a = await one<{ id: string; page_id: string; verifier_enc: string }>(
    `UPDATE youtube_connect_attempts SET used_at = now() WHERE state_hash = $1 AND user_id = $2 AND workspace_id = $3 AND used_at IS NULL AND expires_at > now() RETURNING id, page_id, verifier_enc`,
    [sha256(back.state ?? ""), user.id, currentWorkspace()],
  );
  if (!a) return { pageId: null, outcome: "expired" };
  const end = async (outcome: ConnectOutcome, token?: string | null, channelId?: string) => {
    await q("DELETE FROM youtube_connect_attempts WHERE id = $1", [a.id]);
    if (token) await letGo(token, channelId);
    return { pageId: a.page_id, outcome };
  };
  if (!youtubeOpen() || !(await getPage(a.page_id))) return end("failed");
  if (back.error || !back.code) return end(back.error === "access_denied" ? "denied" : "failed");
  let held: string | null = null;
  try {
    const t = await exchangeCode(back.code, decryptSecret(a.verifier_enc));
    held = t.refresh ?? t.access;
    // People can untick a permission on Google's screen.
    if (!t.refresh || !YOUTUBE_SCOPES.every((s) => t.scopes.includes(s))) return end("permissions", held);
    const channel = await ownChannel(t.access);
    if (!channel) return end("no-channel", held);
    const kept = await q(
      `UPDATE youtube_connect_attempts SET channel = $2, refresh_token_enc = $3, scopes = $4, expires_at = now() + ${ATTEMPT_MINUTES} * interval '1 minute' WHERE id = $1 RETURNING id`,
      [a.id, JSON.stringify(channel), encryptSecret(t.refresh), t.scopes],
    );
    // They started over in another tab meanwhile, which removed this attempt.
    if (!kept.length) return end("expired", held, channel.id);
    return { pageId: a.page_id, outcome: "confirm" };
  } catch (e) {
    if (!(e instanceof GoogleError)) throw e;
    console.warn(JSON.stringify({ event: "youtube_connect_failed", status: e.status, reason: e.reason }));
    return end("failed", held);
  }
}

/** The channel this person came back with and hasn't confirmed yet, and what they allowed for it at Google. */
export async function pendingChannel(userId: string, pageId: string): Promise<(Channel & { access: ChannelAccess }) | null> {
  const r = await one<{ channel: Channel; scopes: string[] }>(
    "SELECT channel, scopes FROM youtube_connect_attempts WHERE user_id = $1 AND page_id = $2 AND workspace_id = $3 AND channel IS NOT NULL AND expires_at > now() ORDER BY expires_at DESC LIMIT 1",
    [userId, pageId, currentWorkspace()],
  );
  return r ? { ...r.channel, access: accessOf(r.scopes) } : null;
}

/** The person says yes to this very channel. Connecting the same one again gives it a new permission and keeps its settings. */
export async function confirmChannel(user: User, pageId: string, channelId: string): Promise<void> {
  mustBeOpen();
  try {
    await tx(async (c) => {
      const a = (
        await c.query<{ channel: ChannelNow; refresh_token_enc: string; scopes: string[] }>(
          "DELETE FROM youtube_connect_attempts WHERE user_id = $1 AND page_id = $2 AND workspace_id = $3 AND channel->>'id' = $4 AND expires_at > now() RETURNING channel, refresh_token_enc, scopes",
          [user.id, pageId, currentWorkspace(), channelId],
        )
      ).rows[0];
      if (!a) throw new YouTubeError("This took too long. Connect YouTube again.", 409);
      const saved = await c.query<{ id: string }>(
        `INSERT INTO youtube_channels (workspace_id, page_id, channel_id, title, handle, picture_url, refresh_token_enc, connected_by, scopes, subscribers) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (page_id) DO UPDATE SET title = excluded.title, handle = excluded.handle, picture_url = excluded.picture_url, refresh_token_enc = excluded.refresh_token_enc,
           subscribers = excluded.subscribers,
           scopes = excluded.scopes,
           connected_by = excluded.connected_by, connected_at = now(), checked_at = now(), tried_at = now(), lost_at = NULL
         WHERE youtube_channels.channel_id = excluded.channel_id AND youtube_channels.workspace_id = excluded.workspace_id RETURNING id`,
        [currentWorkspace(), pageId, a.channel.id, a.channel.title, a.channel.handle, a.channel.picture, a.refresh_token_enc, user.id, a.scopes, a.channel.subscribers ?? null],
      );
      if (!saved.rowCount) throw new YouTubeError("This Page already has another channel. Disconnect that one first.", 409);
      await c.query("UPDATE youtube_uploads SET next_try_at = now(), note = NULL WHERE channel_ref = $1 AND status IN ('queued','uploading','processing')", [saved.rows[0]!.id]);
    });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new YouTubeError(CHANNEL_TAKEN, 409);
    throw e;
  }
}

/** Not this channel, or starting over: forgets what Google handed over for it. */
export async function dropAttempts(userId: string, pageId: string) {
  const gone = await q<{ refresh_token_enc: string | null; channel: Channel | null }>("DELETE FROM youtube_connect_attempts WHERE user_id = $1 AND page_id = $2 AND workspace_id = $3 RETURNING refresh_token_enc, channel", [userId, pageId, currentWorkspace()]);
  for (const g of gone) if (g.refresh_token_enc) await letGo(readToken(g.refresh_token_enc), g.channel?.id);
}
/**
 * Gives back a permission that was never put to use. Google withdraws an account's whole permission at once, which could
 * cut off a channel that is connected. When this workspace has one, or anyone has this channel, it is only forgotten.
 */
async function letGo(token: string | null, channelId?: string) {
  if (!token) return;
  if (await one("SELECT 1 FROM youtube_channels WHERE workspace_id = $1 OR channel_id = $2 LIMIT 1", [currentWorkspace(), channelId ?? null])) return;
  await giveBack(token);
}

// ---- Settings --------------------------------------------------------------------------------

/** `channelId` is the channel the person was looking at, so a yes never counts for another one. */
export async function saveTwinSettings(user: User, pageId: string, channelId: string, s: TwinSettings) {
  if (s.autoSync) {
    mustBeOpen();
    if (s.madeForKids === null || s.syntheticMedia === null) throw new YouTubeError("Answer both questions before turning on automatic sync.");
  }
  // What they agreed to, with who and when. It only fills in the next movies; each upload still needs its own yes.
  const consent = s.autoSync ? { by: user.id, at: new Date().toISOString(), channelId, visibility: s.visibility, madeForKids: s.madeForKids, syntheticMedia: s.syntheticMedia } : null;
  const saved = await q(
    `UPDATE youtube_channels SET visibility = $4, made_for_kids = $5, synthetic_media = $6, auto_sync = $7, auto_consent = $8
     WHERE page_id = $1 AND workspace_id = $2 AND channel_id = $3 AND (NOT $7 OR refresh_token_enc IS NOT NULL) RETURNING id`,
    [pageId, currentWorkspace(), channelId, s.visibility, s.madeForKids, s.syntheticMedia, s.autoSync, consent && JSON.stringify(consent)],
  );
  if (!saved.length) throw new YouTubeError("This channel isn't connected any more. Reload the page.", 409);
}

/**
 * Withdraws the permission at Google and deletes everything stored about the channel. Its videos stay on YouTube.
 * `movies`: the ones whose stored file YouTube may have been the last to need.
 */
export async function disconnectChannel(pageId: string): Promise<{ toldGoogle: boolean; movies: string[] }> {
  const { token, movies } = await tx(async (c) => {
    const held = await c.query<{ id: string }>("SELECT id FROM batches WHERE page_id = $1 AND workspace_id = $2 AND status IN ('published','scheduled','removed') AND video_path IS NOT NULL", [pageId, currentWorkspace()]);
    // Its comments leave the Inbox with it: they were read with a permission that ends here.
    await c.query("DELETE FROM inbox_threads WHERE page_id = $1 AND source = 'youtube' AND EXISTS (SELECT 1 FROM youtube_channels WHERE page_id = $1 AND workspace_id = $2)", [pageId, currentWorkspace()]);
    const r = await c.query<{ refresh_token_enc: string | null }>("DELETE FROM youtube_channels WHERE page_id = $1 AND workspace_id = $2 RETURNING refresh_token_enc", [pageId, currentWorkspace()]);
    if (!r.rowCount) throw new YouTubeError("No channel is connected.", 404);
    await dropYouTubeNotes([pageId], (sql, values) => c.query(sql, values));
    return { token: r.rows[0]!.refresh_token_enc, movies: held.rows.map((h) => h.id) };
  });
  if (!token) return { toldGoogle: true, movies }; // Google had already ended it
  const readable = readToken(token);
  const toldGoogle = !!readable && (await giveBack(readable));
  // Their turn in the next round's upkeep, so a Page that was cut off with this one soon says so.
  await q("UPDATE youtube_channels SET tried_at = '-infinity' WHERE workspace_id = $1 AND refresh_token_enc IS NOT NULL", [currentWorkspace()]);
  return { toldGoogle, movies };
}

// ---- For the uploads and the upkeep ----------------------------------------------------------

/** A short-lived token for a channel. Notes it when Google says the permission is gone. */
export async function accessFor(ref: string): Promise<string> {
  const r = await one<{ refresh_token_enc: string | null }>("SELECT refresh_token_enc FROM youtube_channels WHERE id = $1", [ref]);
  if (!r?.refresh_token_enc) throw new GoogleError(400, "invalid_grant", "The connection to YouTube was lost.");
  try {
    const token = readToken(r.refresh_token_enc);
    if (!token) throw new GoogleError(400, "invalid_grant", "The stored connection can't be read any more.");
    return await freshAccess(token);
  } catch (e) {
    // Only this token: the person may have reconnected while Google was answering.
    if (e instanceof GoogleError && e.lostAccess) await q("UPDATE youtube_channels SET refresh_token_enc = NULL, lost_at = now() WHERE id = $1 AND refresh_token_enc = $2", [ref, r.refresh_token_enc]);
    throw e;
  }
}

/** Confirms each connection about once a day, and deletes what may no longer be kept. For every workspace. */
export async function channelUpkeep(limit = 20) {
  // Sign-ins never finished.
  const old = await q<{ refresh_token_enc: string | null; workspace_id: string; channel: Channel | null }>("DELETE FROM youtube_connect_attempts WHERE expires_at < now() RETURNING refresh_token_enc, workspace_id, channel");
  for (const a of old) if (a.refresh_token_enc) await inWorkspace(a.workspace_id, () => letGo(readToken(a.refresh_token_enc!), a.channel?.id));

  const due = config.youtube.clientId
    ? await q<{ id: string; channel_id: string }>("SELECT id, channel_id FROM youtube_channels WHERE refresh_token_enc IS NOT NULL AND tried_at < now() - interval '20 hours' ORDER BY tried_at LIMIT $1", [limit])
    : [];
  for (const c of due) {
    await q("UPDATE youtube_channels SET tried_at = now() WHERE id = $1", [c.id]);
    try {
      const now = await ownChannel(await accessFor(c.id));
      if (now?.id === c.channel_id) await q("UPDATE youtube_channels SET title = $2, handle = $3, picture_url = $4, subscribers = $5, checked_at = now() WHERE id = $1", [c.id, now.title, now.handle, now.picture, now.subscribers]);
      else await q("UPDATE youtube_channels SET refresh_token_enc = NULL, lost_at = now() WHERE id = $1", [c.id]); // the channel is gone, or the permission is for another
    } catch (e) {
      if (!(e instanceof GoogleError)) throw e;
    }
  }
  const removed = await q(
    `DELETE FROM youtube_channels WHERE lost_at < now() - ${KEEP_LOST_DAYS} * interval '1 day' OR checked_at < now() - ${MAX_UNCHECKED_DAYS} * interval '1 day' RETURNING id, page_id`,
  );
  if (removed.length) {
    const pages = removed.map((r) => (r as { page_id: string }).page_id);
    await q("DELETE FROM inbox_threads WHERE source = 'youtube' AND page_id = ANY($1)", [pages]);
    await dropYouTubeNotes(pages);
  }
  await q("DELETE FROM youtube_daily_use WHERE day < current_date - 7");
  return { checked: due.length, removed: removed.length };
}
