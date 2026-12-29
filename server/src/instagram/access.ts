import { config } from "../config.js";
import { currentWorkspace } from "../workspace.js";

/** A problem to tell the person about, in words for them. */
export class InstagramError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    /** What Instagram answered, for a change that may have been made all the same. */
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}

/**
 * Who may use Instagram: only the workspaces named in INSTAGRAM_WORKSPACES, and nobody while it is empty. Looking an
 * account up, linking it and posting ask here. Disconnecting and stopping a post never do, so both always work.
 */
export const instagramOpen = () => config.instagram.on && (config.instagram.workspaces === "all" || config.instagram.workspaces.includes(currentWorkspace()));

/** The same for a query over all workspaces: their ids, or "*" for every one. */
export const openWorkspaces = () => (!config.instagram.on ? [] : config.instagram.workspaces === "all" ? ["*"] : config.instagram.workspaces);

export function mustBeOpen(status = 503, more = "") {
  if (!instagramOpen()) throw new InstagramError(`Instagram isn't switched on for this workspace.${more}`, status);
}
