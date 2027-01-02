/**
 * Several posts an AI app prepared as one request: the person sees one list and answers once. Each post stays a line of
 * its own in ai_actions, and says here which list it is in and where. Only adds, so the version still running is not affected.
 */
export const aiGroupsMigration = `
CREATE TABLE IF NOT EXISTS ai_groups (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
  card_code     text,
  approved_at   timestamptz, -- a yes is in force: what still waits goes out, one after the other
  approved_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  stopped_at    timestamptz,
  replaced_at   timestamptz, -- a newer list took its posts
  busy_until    timestamptz, -- someone is sending its posts until then
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_groups_going ON ai_groups (approved_at) WHERE approved_at IS NOT NULL;
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES ai_groups(id) ON DELETE SET NULL;
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS group_at integer;
CREATE INDEX IF NOT EXISTS ai_actions_group ON ai_actions (group_id, group_at) WHERE group_id IS NOT NULL;
`;
