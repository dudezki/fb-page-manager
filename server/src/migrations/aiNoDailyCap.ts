/**
 * An AI app the person lets send more than the workspace's 10 uploads a day to YouTube. The upload remembers it, and is
 * counted apart, so it doesn't use up the 10 of everything else. Google's own 100 a day for the whole app stay.
 */
export const aiNoDailyCapMigration = `
ALTER TABLE ai_connections ADD COLUMN no_daily_cap boolean NOT NULL DEFAULT false;
ALTER TABLE youtube_uploads ADD COLUMN uncapped boolean NOT NULL DEFAULT false;
ALTER TABLE youtube_daily_use ADD COLUMN uncapped integer NOT NULL DEFAULT 0; -- how many of \`uploads\`
`;
