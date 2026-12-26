import { config } from "../config.js";
import { currentWorkspace } from "../workspace.js";

/**
 * Who may use Instagram: only the workspaces named in INSTAGRAM_WORKSPACES, and nobody while it is empty. Looking an
 * account up and linking it ask here. Disconnecting never does, so it always works.
 */
export const instagramOpen = () => config.instagram.on && (config.instagram.workspaces === "all" || config.instagram.workspaces.includes(currentWorkspace()));
