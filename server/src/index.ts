// Local development server. On Vercel, api/index.js uses buildApp() instead.
import { buildApp, runScheduledWork } from "./app.js";
import { config } from "./config.js";
import { ready } from "./db.js";

await ready();
const app = await buildApp();
await app.listen({ host: "127.0.0.1", port: config.port });

// Locally there is no Vercel Cron, so sync every 6 hours while the server runs.
const tick = () => void runScheduledWork().catch((e) => app.log.warn(`Scheduled sync: ${e}`));
setTimeout(tick, 5_000).unref();
setInterval(tick, 6 * 3600_000).unref();
