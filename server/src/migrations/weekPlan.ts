/**
 * Plan a week: one row per plan the AI drafted. Its ideas are ordinary photo-post drafts that also know their plan, the
 * idea's title and the time picked for them. ai_spend.plan_id adds up what a plan cost, photos of removed ideas included;
 * it has no foreign key because a stopped plan's cost is recorded and its plan never saved.
 */
export const weekPlanMigration = `
CREATE TABLE week_plans (
  id           uuid PRIMARY KEY,
  page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  character_id uuid REFERENCES characters(id) ON DELETE SET NULL,
  first_day    date NOT NULL,
  timezone     text NOT NULL,
  steer        text NOT NULL DEFAULT '',
  provider     text NOT NULL,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX week_plans_page ON week_plans (page_id, created_at DESC);

ALTER TABLE photo_posts
  ADD COLUMN plan_id     uuid REFERENCES week_plans(id) ON DELETE SET NULL,
  ADD COLUMN idea_title  text,
  ADD COLUMN planned_for timestamptz;
CREATE INDEX photo_posts_plan ON photo_posts (plan_id) WHERE plan_id IS NOT NULL;

ALTER TABLE ai_spend ADD COLUMN plan_id uuid;
CREATE INDEX ai_spend_plan ON ai_spend (plan_id) WHERE plan_id IS NOT NULL;
`;
