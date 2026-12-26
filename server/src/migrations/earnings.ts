/**
 * What a Page earned from Facebook's Content Monetization, as Facebook estimates it (Figma 94).
 * One row per day and source: `total` for the day's whole amount, or one of Facebook's own names when it splits the
 * amount (by content type). `pages.earnings_state` says how the last try ended: `ok`, `none` (the Page isn't in
 * Content Monetization) or `denied` (the token's owner may not see monetization insights); null until the first try.
 * `posts.earnings` is one post's amount, null wherever Facebook gave none.
 * Add-only: the version still running is unaffected. Rows go with their Page (ON DELETE CASCADE).
 */
export const earningsMigration = `
CREATE TABLE IF NOT EXISTS page_earnings (
  page_id  text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  day      date NOT NULL,
  source   text NOT NULL DEFAULT 'total',
  amount   double precision NOT NULL,
  currency text,
  PRIMARY KEY (page_id, day, source)
);
ALTER TABLE pages ADD COLUMN IF NOT EXISTS earnings_state text;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS earnings_synced_at timestamptz;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS earnings_probed_at timestamptz;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS earnings double precision;
`;
