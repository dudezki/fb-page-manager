import { config } from "../config.js";
import { currentWorkspace } from "../workspace.js";
import { YouTubeError } from "./google.js";

/**
 * Who may use YouTube: only the workspaces named in YOUTUBE_WORKSPACES, and nobody while it is empty. Everything that
 * connects a channel or sends a video asks here. Disconnecting and deleting stored data never do, so both always work.
 */
export const youtubeOpen = () => config.youtube.on && (config.youtube.workspaces === "all" || config.youtube.workspaces.includes(currentWorkspace()));

/** The same for a query over all workspaces: their ids, or "*" for every one. */
export const openWorkspaces = () => (!config.youtube.on ? [] : config.youtube.workspaces === "all" ? ["*"] : config.youtube.workspaces);

export function mustBeOpen(status = 503, more = "") {
  if (!youtubeOpen()) throw new YouTubeError(`YouTube isn't switched on for this workspace.${more}`, status);
}
