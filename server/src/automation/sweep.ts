import { q } from "../db.js";
import { handleMessage } from "./run.js";
import { claimRun, finishRun } from "./store.js";

/**
 * The safety net under the webhook: messages on a Test Page that no run finished. Not scheduled yet; its cron comes
 * with automatic sending (step 8 of docs/inbox-automation-plan.md). Messages from before the Page was switched or
 * resumed are never answered.
 */
const FRESH_MS = 15 * 60_000;

export async function sweep(budgetMs = 200_000): Promise<{ ran: number; late: number; stuck: number }> {
  const started = Date.now();
  const stuck = await q(
    `UPDATE automation_runs SET outcome = 'failed', reason = 'it took too long', finished_at = now()
     WHERE finished_at IS NULL AND started_at < now() - interval '2 minutes' RETURNING id`,
  );
  const rows = await q<{ page_id: string; thread_id: string; fb_id: string; created_at: Date; mode: "test" }>(
    `SELECT DISTINCT ON (t.id) t.page_id, t.id AS thread_id, i.fb_id, i.created_at, a.mode
     FROM automation_pages a
     JOIN LATERAL (SELECT max(e.at) AS since FROM automation_events e WHERE e.page_id = a.page_id AND e.kind IN ('mode','resume')) s ON true
     JOIN inbox_threads t ON t.page_id = a.page_id AND t.kind = 'message' AND t.last_fan_at > now() - interval '24 hours'
     JOIN inbox_items i ON i.thread_id = t.id AND NOT i.from_page AND i.created_at = t.last_fan_at
     WHERE a.mode = 'test' AND a.paused_at IS NULL AND i.created_at > s.since AND i.created_at < now() - interval '1 minute'
       AND NOT EXISTS (SELECT 1 FROM automation_runs r WHERE r.page_id = a.page_id AND r.trigger_mid = i.fb_id)
     ORDER BY t.id, i.fb_id DESC LIMIT 50`,
  );
  let ran = 0;
  let late = 0;
  for (const r of rows) {
    if (Date.now() - started > budgetMs) break;
    const m = { pageId: r.page_id, threadId: r.thread_id, mid: r.fb_id, at: r.created_at };
    if (Date.now() - r.created_at.getTime() < FRESH_MS) {
      await handleMessage(m, { settleMs: 0 });
      ran++;
      continue;
    }
    // A late automatic answer reads worse than a person's.
    const id = await claimRun({ ...m, mode: r.mode });
    if (id) await finishRun(id, { outcome: "skipped", reason: "noticed too late, left for a person" });
    late++;
  }
  return { ran, late, stuck: stuck.length };
}
