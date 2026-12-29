/**
 * A thumbnail approved together with a video for YouTube, instead of the movie's own. The file is listed in youtube_files,
 * whose clean-up deletes it; a movie sent to YouTube alone has no video on Facebook to list it under.
 */
export const youtubeThumbnailMigration = `
ALTER TABLE youtube_uploads ADD COLUMN thumb_path text;
ALTER TABLE youtube_files ALTER COLUMN fb_video_id DROP NOT NULL;
`;
