/** The text setup a person starts a Page's thumbnails with: one per person per Page. See thumbnailDefaults.ts. */
export const thumbnailDefaultsMigration = `
CREATE TABLE thumbnail_defaults (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id  text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  design   jsonb NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, page_id)
);
CREATE INDEX thumbnail_defaults_page ON thumbnail_defaults (page_id);
`;
