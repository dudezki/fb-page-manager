/**
 * Each channel's subscriber count, for the Page switcher. Saved with the daily check of the channel's name and picture,
 * so opening the switcher asks Google nothing. Null when the channel hides its count, and until the first check.
 * Add-only: the version still running is unaffected. Connected channels are checked in the next round, so their
 * number appears within minutes, not a day.
 */
export const youtubeSubscribersMigration = `
ALTER TABLE youtube_channels ADD COLUMN IF NOT EXISTS subscribers integer;
UPDATE youtube_channels SET tried_at = '-infinity' WHERE refresh_token_enc IS NOT NULL;
`;
