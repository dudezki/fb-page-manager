// Creates the super admin from OWNER_EMAIL (if missing) and emails a one-time set-password link.
// Run once after deploying:  npm run owner:invite -w server   (with the production env pulled locally)
import { inviteOwner } from "../auth.js";
import { config } from "../config.js";
import { pool, ready } from "../db.js";
import { mailConfigured } from "../mail.js";

if (!config.ownerEmail) {
  console.error("OWNER_EMAIL is not set. Add the super admin's address to the environment and run this again.");
  process.exit(1);
}
if (!process.argv.includes("--send")) {
  console.log(`Dry run. Would email a set-password link to ${config.ownerEmail} from ${config.mail.user ?? "(GMAIL_USER not set)"}.`);
  console.log(`Link base: ${config.appUrl}/set-password`);
  console.log(`Mail configured: ${mailConfigured()}. Re-run with --send to send it.`);
  process.exit(0);
}
await ready();
const r = await inviteOwner();
console.log(r.reason);
await pool.end();
