/**
 * New posts start without #AIGenerated; the AI label switch adds it when someone wants it. Drafts that exist keep what
 * they have. Only changes a default, so the version still running is unaffected. Safe to run again.
 */
export const aiLabelOffMigration = `ALTER TABLE photo_posts ALTER COLUMN ai_label SET DEFAULT false;`;
