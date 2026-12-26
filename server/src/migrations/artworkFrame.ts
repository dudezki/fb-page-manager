/** Thumbnail artwork repainted from a video frame: the frame's moment in seconds. The frame itself isn't kept. */
export const artworkFrameMigration = `
ALTER TABLE video_artwork ADD COLUMN IF NOT EXISTS frame_at real;
`;
