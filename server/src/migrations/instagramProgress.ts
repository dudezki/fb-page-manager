/**
 * How far a copy's file is on its way to Instagram, 0 to 1, for the progress ring. NULL while nothing is being sent.
 * Only adds a column, so the version still running is unaffected.
 */
export const instagramProgressMigration = `ALTER TABLE instagram_posts ADD COLUMN progress real;`;
