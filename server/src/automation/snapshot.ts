import { getProvider } from "../ai/providers.js";
import { q } from "../db.js";
import { listSavedReplies } from "../inbox/savedReplies.js";
import { getPageSettings } from "../pageSettings.js";
import type { Graph } from "./graph.js";
import { modelName } from "./modelName.js";
import type { AutomationSettings } from "./settings.js";

/**
 * The workflow as it was when a run used it, kept with the run. Saved replies, limits, the persona and the model all
 * change without a deploy, so a version number would not say what ran. It holds nothing about the customer (their
 * message, the path and the reply are in the log beside it) and no token or key.
 */
export interface Snapshot {
  deployedAt: string;
  mode: string;
  graph: Graph;
  settings: AutomationSettings;
  savedReplies: { name: string; text: string }[];
  persona: string;
  category: string;
  language: string;
  audience: string;
  /** Who speaks: the persona or a narrator. */
  voice: string;
  /** What an Agent without a model of its own used. */
  model: string;
}

export async function saveSnapshot(runId: string, pageId: string, o: { workflow: { graph: Graph; deployedAt: string }; mode: string; settings: AutomationSettings }): Promise<void> {
  const [page, replies] = await Promise.all([getPageSettings(pageId), listSavedReplies(pageId)]);
  const s: Snapshot = {
    deployedAt: o.workflow.deployedAt,
    mode: o.mode,
    graph: o.workflow.graph,
    settings: o.settings,
    savedReplies: replies.map(({ name, text }) => ({ name, text })),
    persona: page?.persona ?? "",
    category: page?.category ?? "",
    language: page?.language ?? "",
    audience: page?.audience ?? "",
    voice: page?.aiRole ?? "",
    model: modelName((await getProvider("", page, pageId)).label),
  };
  await q("UPDATE automation_runs SET snapshot = $2 WHERE id = $1", [runId, JSON.stringify(s)]);
}
