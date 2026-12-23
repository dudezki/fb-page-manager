import { FIRST_WORKSPACE } from "./workspaces.js";

/**
 * Workspaces, stage 2: the membership is now where role, status and limits live, and settings are kept per workspace.
 *
 * Going back to the version before this one stays possible. The old columns on `users` are kept equal to the first
 * workspace's membership, both ways, so someone disabled after the upgrade is still disabled after a rollback. Two
 * things that version can no longer do: save Settings (it upserts on `key` alone), and invite someone new (a new
 * account no longer joins the first workspace by itself, or people invited elsewhere would).
 */
export const workspaceIsolationMigration = `
DROP TRIGGER users_to_first_workspace ON users;
DROP FUNCTION copy_user_to_first_workspace();

CREATE FUNCTION copy_user_to_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE workspace_members SET role = NEW.role, status = NEW.status, uploads_per_day = NEW.uploads_per_day, ai_per_day = NEW.ai_per_day
    WHERE workspace_id = '${FIRST_WORKSPACE}' AND user_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER users_to_member AFTER UPDATE OF role, status, uploads_per_day, ai_per_day ON users
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION copy_user_to_member();

CREATE FUNCTION copy_member_to_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE users SET role = NEW.role, status = NEW.status, uploads_per_day = NEW.uploads_per_day, ai_per_day = NEW.ai_per_day WHERE id = NEW.user_id;
  RETURN NULL;
END $$;
CREATE TRIGGER member_to_user AFTER INSERT OR UPDATE ON workspace_members
  FOR EACH ROW WHEN (NEW.workspace_id = '${FIRST_WORKSPACE}' AND pg_trigger_depth() = 0) EXECUTE FUNCTION copy_member_to_user();

-- When this person said yes to this workspace. Null: invited, or disabled before they answered.
ALTER TABLE workspace_members ADD COLUMN accepted_at timestamptz;
UPDATE workspace_members m SET accepted_at = m.created_at FROM users u WHERE u.id = m.user_id AND m.status <> 'invited' AND u.password_hash IS NOT NULL;

-- When a daily sync of this Page last started, whether or not it finished.
ALTER TABLE pages ADD COLUMN sync_tried_at timestamptz;

ALTER TABLE settings DROP CONSTRAINT settings_pkey, ADD PRIMARY KEY (workspace_id, key);

DROP INDEX wardrobe_saved_name;
CREATE UNIQUE INDEX wardrobe_saved_name ON wardrobe_outfits (workspace_id, lower(name)) WHERE kind = 'saved' AND archived_at IS NULL;

CREATE OR REPLACE VIEW ai_spend_all AS
  SELECT id, feature, what, model, page_id, user_id, cost_usd::float8 AS cost, created_at AS at, tokens_in, tokens_out, workspace_id FROM ai_spend
  UNION ALL
  SELECT m.id, 'motion', CASE WHEN m.title = '' THEN 'Motion video' ELSE m.title END, m.model, m.page_id, m.created_by, coalesce(m.cost_usd, m.est_cost_usd)::float8, m.started_at, NULL::integer, NULL::integer, p.workspace_id
  FROM motion_videos m JOIN pages p ON p.id = m.page_id WHERE m.started_at IS NOT NULL AND m.status IN ('running','done','stopped','saved','deleted');
`;
