import { one, pool, migrations } from "../db.js";
import { decryptSecret } from "../security.js";
import { inWorkspace } from "../workspace.js";
import { disconnectChannel } from "./channels.js";
import { giveBack } from "./google.js";
import { releaseCopy, sweepFiles } from "./upload.js";

/**
 * Removes one channel for somebody who asked by email and can't press Disconnect (docs/youtube.md). For the operator,
 * from a terminal that already has the database and its encryption key: the app has no address or role for it.
 * Google is told first. Deleting the rows alone would leave the permission standing with nothing left to withdraw it.
 */
export async function removeChannel(channelId: string, confirmed: boolean): Promise<{ removed: boolean; say: string }> {
  // Asked on the pool itself: any other query would first migrate the database to this copy of the code.
  const version = (await pool.query<{ version: number }>("SELECT version FROM schema_version")).rows[0]?.version;
  if (version !== migrations.length) return { removed: false, say: `Stopped: the database is at version ${version}, this code at ${migrations.length}. Use the code that is live.` };

  const c = await one<{ workspace_id: string; page_id: string; title: string; refresh_token_enc: string | null; workspace: string; page: string; uploads: number }>(
    `SELECT c.workspace_id, c.page_id, c.title, c.refresh_token_enc, w.name AS workspace, p.name AS page, (SELECT count(*)::int FROM youtube_uploads u WHERE u.channel_ref = c.id) AS uploads
     FROM youtube_channels c JOIN workspaces w ON w.id = c.workspace_id JOIN pages p ON p.id = c.page_id WHERE c.channel_id = $1`,
    [channelId],
  );
  if (!c) return { removed: false, say: "Nothing is stored for this channel." };
  const what = `${c.title} (${channelId}), connected to ${c.page} in ${c.workspace}, with ${c.uploads} upload record${c.uploads === 1 ? "" : "s"}`;
  if (!confirmed) return { removed: false, say: `Found ${what}. Nothing was changed.` };

  if (c.refresh_token_enc) {
    let token: string;
    try {
      token = decryptSecret(c.refresh_token_enc);
    } catch {
      return { removed: false, say: "Stopped: this TOKEN_ENCRYPTION_KEY can't read the stored permission, so Google can't be told. Nothing was deleted." };
    }
    if (!(await giveBack(token))) return { removed: false, say: "Stopped: Google didn't confirm the withdrawal. Nothing was deleted. Try again, or ask the person to remove the access in their Google Account first." };
  }
  const files = await inWorkspace(c.workspace_id, async () => {
    const { movies } = await disconnectChannel(c.page_id);
    let left = 0;
    for (const m of movies) await releaseCopy(m).catch(() => left++);
    await sweepFiles();
    return left;
  });
  return { removed: true, say: `Removed ${what}. Google withdrew the permission. Videos on YouTube stay there.${files ? ` ${files} stored video${files === 1 ? "" : "s"} couldn't be deleted now; the daily clean-up does it.` : ""}` };
}
