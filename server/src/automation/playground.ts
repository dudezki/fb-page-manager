import { z } from "zod";
import { modelName } from "./modelName.js";
import type { ChatState } from "./capabilities.js";
import { pageContext } from "./context.js";
import { execute } from "./execute.js";
import type { Graph } from "./graph.js";
import { getAutomation } from "./store.js";

/** The Playground runs the draft on what the owner types. It sends nothing, and saves nothing to the Inbox. */

export const PlaygroundRequest = z
  .object({
    messages: z.array(z.object({ fromPage: z.boolean(), text: z.string().trim().min(1).max(2000) })).min(1).max(40).refine((m) => !m.at(-1)!.fromPage, "The last message must be the customer's."),
    /** What earlier messages in this Playground chat left behind. */
    state: z.object({ notes: z.string().max(2000), tags: z.array(z.string().max(30)).max(10), quote: z.record(z.string().max(40), z.string().max(200)) }),
    asIf: z.enum(["now", "open", "closed"]),
  })
  .strict();

export async function playground(pageId: string, graph: Graph, o: z.infer<typeof PlaygroundRequest>, signal: AbortSignal) {
  const started = Date.now();
  const [page, automation] = await Promise.all([pageContext(pageId, "Customer"), getAutomation(pageId)]);
  const state: ChatState = structuredClone(o.state);
  const nothing = async () => {};
  const r = await execute({
    ...page,
    graph,
    items: o.messages,
    state,
    effects: { saveNotes: nothing, saveQuote: nothing, saveTags: nothing },
    now: new Date(),
    pretendOpen: o.asIf === "now" ? undefined : o.asIf === "open",
    openingLine: o.messages.some((m) => m.fromPage) ? "" : automation.settings.openingLine,
    repliesToday: o.messages.filter((m) => m.fromPage).length,
    what: "Automation Playground",
    signal,
  });
  return {
    reply: r.reply || null,
    held: r.held?.reason ?? null,
    handedOver: r.handedOver ? r.reason : null,
    path: r.path,
    notReached: r.notReached,
    state,
    model: r.provider ? modelName(r.provider) : null,
    costUsd: r.costUsd,
    ms: Date.now() - started,
  };
}
