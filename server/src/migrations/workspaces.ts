/** The workspace everything belonged to before there were several. New rows land here until each query names its own. */
export const FIRST_WORKSPACE = "00000000-0000-4000-8000-000000000001";

/**
 * Workspaces, stage 1: the structure only. Nothing reads it yet, and nothing is removed or renamed, so the version
 * before this one keeps working on the same database, during the deploy and after a rollback.
 *
 * - `users` is still where role, status and limits are changed. A trigger copies each change to `workspace_members`,
 *   whichever version of the app made it. Stage 2 makes the membership the source and drops the trigger.
 * - Tables that always hang off a Page get no column: the Page says whose they are. Uploads, AI spend and usage can
 *   exist without a Page, so they get their own.
 * - `settings` keeps `key` as its primary key for now, because the version before this one upserts on it.
 * - Wardrobe rows without a workspace are the built-in catalog.
 */
export const workspacesMigration = `
CREATE TABLE workspaces (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL CHECK (name <> ''),
  created_at   timestamptz NOT NULL DEFAULT now(),
  suspended_at timestamptz
);
INSERT INTO workspaces (id, name)
  VALUES ('${FIRST_WORKSPACE}', coalesce((SELECT nullif(btrim(name), '') || '’s workspace' FROM users WHERE role = 'owner'), 'My workspace'));

CREATE TABLE workspace_members (
  workspace_id    uuid NOT NULL REFERENCES workspaces(id),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('owner','contributor')),
  status          text NOT NULL CHECK (status IN ('invited','active','disabled')),
  uploads_per_day int  NOT NULL CHECK (uploads_per_day BETWEEN 0 AND 500),
  ai_per_day      int  NOT NULL CHECK (ai_per_day BETWEEN 0 AND 2000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user ON workspace_members(user_id);
CREATE UNIQUE INDEX one_owner_per_workspace ON workspace_members(workspace_id) WHERE role = 'owner';
INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day, created_at)
  SELECT '${FIRST_WORKSPACE}', id, role, status, uploads_per_day, ai_per_day, created_at FROM users;

CREATE FUNCTION copy_user_to_first_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day)
    VALUES ('${FIRST_WORKSPACE}', NEW.id, NEW.role, NEW.status, NEW.uploads_per_day, NEW.ai_per_day)
  ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role, status = excluded.status,
    uploads_per_day = excluded.uploads_per_day, ai_per_day = excluded.ai_per_day;
  RETURN NULL;
END $$;
CREATE TRIGGER users_to_first_workspace AFTER INSERT OR UPDATE OF role, status, uploads_per_day, ai_per_day ON users
  FOR EACH ROW EXECUTE FUNCTION copy_user_to_first_workspace();

-- Who runs the platform. Not a workspace role.
ALTER TABLE users ADD COLUMN is_platform_admin boolean NOT NULL DEFAULT false;
UPDATE users SET is_platform_admin = true WHERE role = 'owner';

ALTER TABLE sessions     ADD COLUMN workspace_id uuid NOT NULL DEFAULT '${FIRST_WORKSPACE}' REFERENCES workspaces(id);
ALTER TABLE invites      ADD COLUMN workspace_id uuid NOT NULL DEFAULT '${FIRST_WORKSPACE}' REFERENCES workspaces(id);
ALTER TABLE pages        ADD COLUMN workspace_id uuid NOT NULL DEFAULT '${FIRST_WORKSPACE}' REFERENCES workspaces(id);
ALTER TABLE batches      ADD COLUMN workspace_id uuid NOT NULL DEFAULT '${FIRST_WORKSPACE}' REFERENCES workspaces(id);
ALTER TABLE ai_spend     ADD COLUMN workspace_id uuid NOT NULL DEFAULT '${FIRST_WORKSPACE}' REFERENCES workspaces(id);
ALTER TABLE usage_events ADD COLUMN workspace_id uuid NOT NULL DEFAULT '${FIRST_WORKSPACE}' REFERENCES workspaces(id);
ALTER TABLE settings     ADD COLUMN workspace_id uuid NOT NULL DEFAULT '${FIRST_WORKSPACE}' REFERENCES workspaces(id);
CREATE INDEX pages_workspace ON pages(workspace_id);
CREATE INDEX batches_workspace_created ON batches(workspace_id, created_at DESC);
CREATE INDEX ai_spend_workspace_created ON ai_spend(workspace_id, created_at);

ALTER TABLE wardrobe_items      ADD COLUMN workspace_id uuid REFERENCES workspaces(id);
ALTER TABLE wardrobe_outfits    ADD COLUMN workspace_id uuid REFERENCES workspaces(id);
ALTER TABLE wardrobe_attributes ADD COLUMN workspace_id uuid REFERENCES workspaces(id);
ALTER TABLE wardrobe_hair       ADD COLUMN workspace_id uuid REFERENCES workspaces(id);
UPDATE wardrobe_outfits SET workspace_id = '${FIRST_WORKSPACE}' WHERE kind = 'saved';

-- An outfit someone saves is never part of the built-in catalog, even when the query that saved it names no workspace.
CREATE FUNCTION saved_outfit_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.workspace_id := coalesce(NEW.workspace_id, '${FIRST_WORKSPACE}');
  RETURN NEW;
END $$;
CREATE TRIGGER wardrobe_saved_workspace BEFORE INSERT ON wardrobe_outfits
  FOR EACH ROW WHEN (NEW.kind = 'saved') EXECUTE FUNCTION saved_outfit_workspace();
`;
