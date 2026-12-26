/**
 * What each channel allowed at Google. A channel can give more than uploading and reading (changing and deleting
 * videos, comments, analytics), and people can untick any of it, so the app keeps Google's own list and offers only
 * what it covers. Empty means the two a channel must give to be connected at all, which is all that was asked before.
 * Add-only with defaults: the version still running is unaffected.
 */
export const youtubeScopesMigration = `
ALTER TABLE youtube_channels ADD COLUMN scopes text[] NOT NULL DEFAULT '{}';
ALTER TABLE youtube_connect_attempts ADD COLUMN scopes text[] NOT NULL DEFAULT '{}';
`;
