import { one, q } from "./db.js";
import { defaultPageSettings, PageSettingsFields, type PageSettings } from "./pageSettingsSchema.js";
import { getSettings } from "./settings.js";
import { currentWorkspace } from "./workspace.js";

export * from "./pageSettingsSchema.js";

/** Returns null when the open workspace has no such Page. Unreadable stored values fall back to the defaults. */
export async function getPageSettings(pageId: string): Promise<PageSettings | null> {
  const row = await one<{ settings: unknown }>("SELECT settings FROM pages WHERE id = $1 AND workspace_id = $2", [pageId, currentWorkspace()]);
  if (!row) return null;
  const stored = PageSettingsFields.partial().safeParse(row.settings ?? {});
  return { ...defaultPageSettings(), ...(stored.success ? stored.data : {}) };
}

export async function savePageSettings(pageId: string, settings: PageSettings, rules: string[]): Promise<void> {
  await q("UPDATE pages SET settings = $2, caption_rules = $3 WHERE id = $1 AND workspace_id = $4", [pageId, JSON.stringify(settings), JSON.stringify(rules), currentWorkspace()]);
}

/** The Page's own time zone, or the workspace one. Also used when no Page is given. */
export async function timezoneFor(pageId: string | null): Promise<string> {
  const own = pageId ? (await getPageSettings(pageId))?.timezone : null;
  return own ?? (await getSettings()).timezone;
}
