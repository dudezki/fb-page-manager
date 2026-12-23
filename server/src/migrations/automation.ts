/**
 * Inbox automation: automatic Messenger replies per Page (docs/inbox-automation-plan.md). Appended to the migration
 * list in db.ts; keep this file free of imports so db.ts can load it.
 *
 * - automation_pages: one row per Page that has opened Automation: Off, Test or On, a pause, and the Page's limits.
 * - automation_workflows: the workflow as one validated graph. One draft and one live version per Page; old ones stay.
 * - automation_runs: the log, and the claim that makes one run per customer message (page_id, trigger_mid).
 *   A run that finished without an outcome left its message to a newer one.
 * - automation_events: who paused, resumed, took over, gave back, switched or deployed.
 */
export const automationMigration = `
CREATE TABLE automation_pages (
  page_id        text PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  mode           text NOT NULL DEFAULT 'off' CHECK (mode IN ('off','test','on')),
  paused_at      timestamptz,
  paused_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  paused_reason  text,
  settings       jsonb NOT NULL DEFAULT '{}',
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE automation_workflows (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  status       text NOT NULL CHECK (status IN ('draft','live','old')),
  graph        jsonb NOT NULL,
  deployed_at  timestamptz,
  deployed_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX automation_workflows_one_draft ON automation_workflows (page_id) WHERE status = 'draft';
CREATE UNIQUE INDEX automation_workflows_one_live  ON automation_workflows (page_id) WHERE status = 'live';
CREATE INDEX automation_workflows_versions ON automation_workflows (page_id, deployed_at DESC) WHERE status <> 'draft';

CREATE TABLE automation_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  thread_id    uuid NOT NULL REFERENCES inbox_threads(id) ON DELETE CASCADE,
  trigger_mid  text NOT NULL,
  mode         text NOT NULL CHECK (mode IN ('test','on')),
  workflow_id  uuid,
  path         jsonb NOT NULL DEFAULT '[]',
  step_label   text,
  outcome      text CHECK (outcome IN ('sent','test','handover','not_sent','skipped','failed')),
  reason       text,
  why          text,
  reply_text   text,
  sent_mid     text,
  provider     text,
  cost_usd     numeric(12,6),
  tokens       integer,
  duration_ms  integer,
  message_at   timestamptz NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  UNIQUE (page_id, trigger_mid)
);
CREATE INDEX automation_runs_page ON automation_runs (page_id, started_at DESC);
CREATE INDEX automation_runs_thread ON automation_runs (thread_id, started_at DESC);
CREATE INDEX automation_runs_open ON automation_runs (started_at) WHERE finished_at IS NULL;

CREATE TABLE automation_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  thread_id  uuid REFERENCES inbox_threads(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('pause','resume','take_over','give_back','mode','deploy','rollback')),
  detail     text,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_events_page ON automation_events (page_id, at DESC);

ALTER TABLE inbox_items ADD COLUMN automated boolean NOT NULL DEFAULT false;
-- Which automatic run wrote a draft: it shows as a test reply, or as one held back.
ALTER TABLE inbox_drafts ADD COLUMN run_id uuid REFERENCES automation_runs(id) ON DELETE SET NULL;
ALTER TABLE inbox_threads
  ADD COLUMN handler         text NOT NULL DEFAULT 'none' CHECK (handler IN ('none','assistant','person')),
  ADD COLUMN handler_at      timestamptz,
  ADD COLUMN handed_over_at  timestamptz,
  ADD COLUMN handover_reason text,
  ADD COLUMN quote           jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN tags            text[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE TRIGGER inbox_threads_rev_change AFTER UPDATE ON inbox_threads
  FOR EACH ROW
  WHEN ((OLD.unread, OLD.needs_reply, OLD.hidden, OLD.snippet, OLD.last_activity_at, OLD.person_name, OLD.handler, OLD.handed_over_at, OLD.handover_reason)
        IS DISTINCT FROM (NEW.unread, NEW.needs_reply, NEW.hidden, NEW.snippet, NEW.last_activity_at, NEW.person_name, NEW.handler, NEW.handed_over_at, NEW.handover_reason))
  EXECUTE FUNCTION bump_inbox_rev();

-- A chat the assistant is answering is not waiting for anyone; one it handed over is, read or not.
DROP INDEX IF EXISTS inbox_threads_waiting;
CREATE INDEX inbox_threads_waiting ON inbox_threads (page_id, kind)
  WHERE (kind = 'message' AND (handed_over_at IS NOT NULL OR (unread AND handler <> 'assistant'))) OR (kind = 'comment' AND needs_reply AND NOT hidden);
`;

/**
 * - snapshot: the workflow and everything else that shaped a run, as it was then (automation/snapshot.ts). Empty on
 *   runs from before this.
 * - step_id, step_at: the step a run is on and since when, for Watch live.
 */
export const automationWatchMigration = `
ALTER TABLE automation_runs
  ADD COLUMN snapshot jsonb,
  ADD COLUMN step_id  text,
  ADD COLUMN step_at  timestamptz;
`;
