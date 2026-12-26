/**
 * Removes a YouTube channel for somebody who asked by email. Read "When someone asks by email" in docs/youtube.md first.
 *   npm run youtube:remove -w server -- <channel id>             shows what is stored
 *   npm run youtube:remove -w server -- <channel id> --confirm   withdraws the permission at Google, then deletes it
 */
import { pool } from "../db.js";
import { removeChannel } from "../youtube/remove.js";

const [channelId, flag, ...rest] = process.argv.slice(2);
if (!channelId || rest.length || (flag !== undefined && flag !== "--confirm")) {
  console.error("Usage: npm run youtube:remove -w server -- <channel id> [--confirm]");
  process.exit(2);
}
try {
  const { removed, say } = await removeChannel(channelId, flag === "--confirm");
  console.log(say);
  if (flag && !removed) process.exitCode = 1;
} finally {
  await pool.end();
}
