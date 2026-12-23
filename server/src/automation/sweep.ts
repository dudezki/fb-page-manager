import { config } from "../config.js";
import { q } from "../db.js";
import { inPageWorkspace } from "../workspace.js";
import { handOver } from "./handover.js";
import { handleMessage } from "./run.js";
import { claimRun, finishRun } from "./store.js";

/**
 * The safety net under the webhook (GET /api/cron/automation): messages on a Page in Test or On that no run took, and
 * runs that never finished. Messages from before the Page was switched or resumed are never answered.
 */
const FRESH_MS = 15 * 60_000;
const LATE = "noticed too late, left for a person";

/** One chat's failure must not leave the others, which may be another workspace's, unanswered. */
const alone = (fn: () => Promise<unknown>) => fn().catch((e) => console.warn("Automation sweep:", e instanceof Error ? e.message : e));

export async function sweep(budgetMs = 200_000): Promise<{ ran: number; late: number; stuck: number }> {
  const started = Date.now();
  // Past the 5 minutes a function may run, so nothing still working is closed.
  const stuck = await q<{ page_id: string; thread_id: string; mode: string }>(
    `UPDATE automation_runs SET outcome = 'failed', reason = 'it took too long', finished_at = now()
     WHERE finished_at IS NULL AND started_at < now() - interval '5 minutes' RETURNING page_id, thread_id, mode`,
  );
  for (const r of stuck) if (r.mode === "on") await alone(() => inPageWorkspace(r.page_id, () => handOver(r.thread_id, "it took too long")));
  const rows = await q<{ page_id: string; thread_id: string; fb_id: string; created_at: Date; mode: "test" | "on" }>(
    `SELECT DISTINCT ON (t.id) t.page_id, t.id AS thread_id, i.fb_id, i.created_at, a.mode
     FROM automation_pages a
     JOIN LATERAL (SELECT max(e.at) AS since FROM automation_events e WHERE e.page_id = a.page_id AND e.kind IN ('mode','resume')) s ON true
     JOIN inbox_threads t ON t.page_id = a.page_id AND t.kind = 'message' AND t.last_fan_at > now() - interval '24 hours'
     JOIN inbox_items i ON i.thread_id = t.id AND NOT i.from_page AND i.created_at = t.last_fan_at
     WHERE (a.mode = 'test' OR (a.mode = 'on' AND $1)) AND a.paused_at IS NULL AND i.created_at > s.since AND i.created_at < now() - interval '1 minute'
       AND NOT EXISTS (SELECT 1 FROM automation_runs r WHERE r.page_id = a.page_id AND r.trigger_mid = i.fb_id)
       AND NOT EXISTS (SELECT 1 FROM inbox_items p WHERE p.thread_id = t.id AND p.from_page AND NOT p.automated AND p.created_at >= i.created_at)
     ORDER BY t.id, i.fb_id DESC LIMIT 50`,
    [config.automaticSending],
  );
  let ran = 0;
  let late = 0;
  for (const r of rows) {
    if (Date.now() - started > budgetMs) break;
    const m = { pageId: r.page_id, threadId: r.thread_id, mid: r.fb_id, at: r.created_at };
    if (Date.now() - r.created_at.getTime() < FRESH_MS) {
      await alone(() => inPageWorkspace(m.pageId, () => handleMessage(m, { settleMs: 0 })));
      ran++;
      continue;
    }
    // A late automatic answer reads worse than a person's.
    await alone(async () => {
      const id = await claimRun({ ...m, mode: r.mode });
      if (id) await finishRun(id, { outcome: "skipped", reason: LATE });
      if (id && r.mode === "on") await inPageWorkspace(m.pageId, () => handOver(r.thread_id, "their message was noticed too late"));
    });
    late++;
  }
  return { ran, late, stuck: stuck.length };
}
