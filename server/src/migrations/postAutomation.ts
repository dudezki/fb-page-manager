/**
 * Post automation: Plan a week, run for a Page once a week. `armed_at` is when it was last switched on, resumed or given
 * another time; `last_run_at` when it last planned. A time that passed since both is due (plan/postAutomation.ts), so a
 * change of time zone needs no upkeep here. `running_since` keeps two runs apart.
 */
export const postAutomationMigration = `
CREATE TABLE post_automations (
  page_id       text PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  enabled       boolean NOT NULL DEFAULT false,
  weekday       smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  hour          smallint NOT NULL CHECK (hour BETWEEN 0 AND 23),
  posts         smallint NOT NULL CHECK (posts BETWEEN 1 AND 7),
  character_id  uuid REFERENCES characters(id) ON DELETE SET NULL,
  steer         text NOT NULL DEFAULT '',
  armed_at      timestamptz NOT NULL DEFAULT now(),
  paused_at     timestamptz,
  paused_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  running_since timestamptz,
  last_run_at   timestamptz,
  problem       text,
  updated_by    uuid REFERENCES users(id) ON DELETE SET NULL
);
ALTER TABLE week_plans ADD COLUMN automatic boolean NOT NULL DEFAULT false;
`;
