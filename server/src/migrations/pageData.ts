/**
 * Page data (profile suggestions and content ideas). Appended to the migration list in db.ts; keep this file free of
 * imports so db.ts can load it.
 *
 * - page_data_suggestions: AI-proposed new versions of a Page's Bio, Persona facts and Audience notes. Each keeps the
 *   text it was compared against, so the diff stays honest after the field changes. Nothing here is ever applied
 *   automatically: the owner uses or dismisses each one.
 * - page_plans: the latest content pillars for a Page (one row per Page, replaced on each run).
 * - page_ideas: post ideas; "used" ones remember the draft they started.
 */
export const pageDataMigration = `
CREATE TABLE page_data_suggestions (
  id         uuid PRIMARY KEY,
  page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  field      text NOT NULL CHECK (field IN ('bio','persona','audience')),
  current    text NOT NULL,
  proposed   text NOT NULL,
  why        text NOT NULL,
  provider   text NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open','used','dismissed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX page_data_suggestions_open ON page_data_suggestions (page_id, created_at) WHERE status = 'open';

CREATE TABLE page_plans (
  page_id      text PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  pillars      jsonb NOT NULL,
  provider     text NOT NULL,
  post_count   int NOT NULL,
  generated_at timestamptz NOT NULL
);

CREATE TABLE page_ideas (
  id             uuid PRIMARY KEY,
  page_id        text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  title          text NOT NULL,
  description    text NOT NULL,
  pillar         text,
  format         text NOT NULL,
  suggested_time text,
  why            text NOT NULL,
  provider       text NOT NULL,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','used','dismissed')),
  post_id        uuid REFERENCES photo_posts(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX page_ideas_open ON page_ideas (page_id, created_at) WHERE status = 'open';
`;
