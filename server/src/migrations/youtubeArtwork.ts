/** Thumbnail artwork drafted for a video on a Page's YouTube channel, by YouTube's id. Such a draft has no Facebook video or movie. */
export const youtubeArtworkMigration = `
ALTER TABLE video_artwork ADD COLUMN IF NOT EXISTS youtube_id text;
CREATE INDEX IF NOT EXISTS video_artwork_youtube ON video_artwork (page_id, youtube_id, created_at) WHERE youtube_id IS NOT NULL;
`;
