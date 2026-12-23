import { q } from "../db.js";
import { getSettings } from "../settings.js";
import { currentWorkspace } from "../workspace.js";
import { aiKeys } from "./workspaceKeys.js";

/** What AI can do for a Page with the keys there are: write text with the provider it uses, and make pictures and motion videos. */
export interface AiReady {
  text: boolean;
  pictures: boolean;
}

/** Adds to each Page of this workspace whether its AI has a key, so the app can say so instead of offering a button that fails. */
export async function withAi<T extends { id: string }>(pages: T[]): Promise<(T & { ai: AiReady })[]> {
  const [keys, settings, own] = await Promise.all([
    aiKeys(),
    getSettings(),
    q<{ id: string; gateway: boolean; provider: string | null }>("SELECT id, ai_gateway_key_enc IS NOT NULL AS gateway, settings->>'aiProvider' AS provider FROM pages WHERE workspace_id = $1", [currentWorkspace()]),
  ]);
  const has = (provider: string) => keys.some((k) => k.provider === provider && k.source);
  return pages.map((p) => {
    const r = own.find((x) => x.id === p.id);
    const pictures = !!r?.gateway || has("gateway");
    const provider = r?.provider ?? settings.aiProvider;
    return { ...p, ai: { text: provider === "gateway" ? pictures : has(provider), pictures } };
  });
}
