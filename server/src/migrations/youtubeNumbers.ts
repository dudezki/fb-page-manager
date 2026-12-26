/**
 * The channel's numbers on Home. What YouTube last said (totals, and the last 56 days by day where the channel gave
 * the analytics permission) is kept with the channel for an hour, so opening Home doesn't ask Google every time.
 * It goes with the channel's row when the channel is disconnected. Add-only: the version still running is unaffected.
 */
export const youtubeNumbersMigration = `
ALTER TABLE youtube_channels
  ADD COLUMN IF NOT EXISTS numbers jsonb,
  ADD COLUMN IF NOT EXISTS numbers_at timestamptz;
`;
