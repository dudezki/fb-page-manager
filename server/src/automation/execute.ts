import { z } from "zod";
import { AiError, getProvider, timeoutOr, type AiProvider } from "../ai/providers.js";
import type { PageSettings } from "../pageSettingsSchema.js";
import { addNote, addTag, Call, describeUsed, nothingUsed, quoteSummary, runCall, usedLabel, type CapabilityContext } from "./capabilities.js";
import { asksFor, hasKeyword, inHours } from "./conditions.js";
import type { AgentConfig, Capability, Graph } from "./graph.js";
import { agentPrompt, agentSystem, type ChatLine } from "./prompt.js";
import { replyProblem, type ReplyProblem } from "./replyCheck.js";
import { MAX_TOOL_STEPS } from "./settings.js";
import { walk, type AgentResult, type Runners, type WalkResult } from "./walk.js";

/** Runs a workflow for one chat: the walker, the AI and the reply checks. Used by real messages and by the Playground. */

export interface ExecuteInput extends CapabilityContext {
  graph: Graph;
  pageId: string;
  pageName: string;
  settings: PageSettings | null;
  personName: string;
  /** Oldest first, ending with the customer's latest messages. */
  items: ChatLine[];
  tz: string;
  /** The time the workflow believes it is. */
  now: Date;
  /** The Playground can pretend the Page is open or closed. */
  pretendOpen?: boolean;
  /** Said before the first automatic reply in a chat; empty when it has been said, or there is none. */
  openingLine: string;
  /** The chat was passed to the team, who haven't answered yet. */
  waiting?: boolean;
  /** Automatic replies this chat had today. */
  repliesToday: number;
  /** What counts today against the Agent's own limit: answers that never went out too. */
  usedToday: number;
  /** Filled in as the run goes, so a run that fails still knows what it spent. */
  usage?: Usage;
  /** How the AI requests are listed on AI spend. */
  what: string;
  signal?: AbortSignal;
  onStep?: Runners["onStep"];
  /** Told each time the Agent step it is on uses another capability, with all it used so far. */
  onUse?(used: Capability[]): Promise<void>;
}

export interface Usage {
  provider: string | null;
  /** Null when a provider reported no price. */
  costUsd: number | null;
  requestIds: string[];
}

export interface ExecuteResult extends WalkResult, Usage {
  /** Why the reply may not be sent; null when it may. */
  held: ReplyProblem | null;
}

export const newUsage = (): Usage => ({ provider: null, costUsd: 0, requestIds: [] });

/** One attempt may take this long; a slow model gets a second one. */
const ATTEMPT_MS = 45_000;

const Turn = z.object({
  calls: z.array(Call),
  reply: z.string(),
  outcome: z.enum(["answered", "quote_ready", "not_sure", "stop"]),
  reason: z.string(),
  sources: z.array(z.string()),
});

/** The customer's messages since the Page last wrote: a burst is answered, and checked, as one. */
export function latestMessages(items: ChatLine[]): string[] {
  let from = items.length;
  while (from > 0 && !items[from - 1]!.fromPage) from--;
  return items.slice(from).map((i) => i.text);
}

export async function execute(o: ExecuteInput): Promise<ExecuteResult> {
  const usage = o.usage ?? newUsage();
  const latest = latestMessages(o.items);
  const given: string[] = o.items.filter((i) => i.fromPage).map((i) => i.text);
  // The notes are no source: the AI writes in them too, so a price a customer made up could come back as a fact.

  const ask = async (provider: AiProvider, system: string, prompt: string) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await provider.generateJson({
          system,
          prompt,
          schema: Turn,
          effort: "low",
          signal: timeoutOr(ATTEMPT_MS, o.signal),
          onCost: (usd) => (usage.costUsd = usd === null || usage.costUsd === null ? null : usage.costUsd + usd),
          onRequest: (r) => r && usage.requestIds.push(r.id),
        });
      } catch (e) {
        // Only a problem that may pass is tried again: not a budget, a missing key or a stop.
        const passing = e instanceof AiError && (e.status === 502 || e.status === 429);
        if (o.signal?.aborted || attempt > 1 || !passing) throw e;
      }
    }
  };

  const agent = async (config: AgentConfig, name: "Agent" | "Collect details", done: "quote_ready" | "complete"): Promise<AgentResult> => {
    if (o.usedToday >= config.repliesPerChat) {
      return { reply: "", exit: "not_sure", why: "", reason: `reached ${config.repliesPerChat} a day in this chat`, detail: `Reached its limit of ${config.repliesPerChat} a day in this chat`, label: name };
    }
    const provider = await getProvider(o.what, config.model ? { aiProvider: "gateway", aiModel: config.model } : o.settings, o.pageId);
    usage.provider = provider.label;
    given.push(config.instructions);
    const used = nothingUsed(name === "Agent" ? o.onUse : undefined);
    const system = agentSystem({ pageName: o.pageName, settings: o.settings, config });
    const when = new Intl.DateTimeFormat("en-US", { timeZone: o.tz, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    const base = () =>
      agentPrompt({ personName: o.personName, items: o.items, notes: o.state.notes, tags: o.state.tags, quote: o.state.quote, details: config.details, collects: config.capabilities.quote, now: when.format(o.now), waiting: o.waiting });
    const results: string[] = [];
    let turn: z.infer<typeof Turn> | null = null;
    let rewritten = false;
    for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
      const last = step === MAX_TOOL_STEPS;
      const prompt = [base(), results.length ? `Results of the capabilities you used:\n${results.join("\n\n")}` : "", last ? "Don't use more capabilities. Answer now." : ""].filter(Boolean).join("\n\n");
      turn = await ask(provider, system, prompt);
      if (last || turn.outcome === "stop") break;
      let read = false;
      for (const call of turn.calls.slice(0, 8)) {
        const back = await runCall(call, config, o, used);
        if (back) {
          results.push(back);
          read = true;
        }
      }
      // The team gets the chat, and the Hand over step has its own words.
      if (!read && !turn.reply.trim() && turn.outcome === "not_sure") break;
      if (read || !turn.reply.trim()) {
        if (!read) results.push("Done. Now write the reply.");
        continue;
      }
      const problem = replyProblem(turn.reply, { persona: o.settings?.persona ?? "", sources: [...given, ...used.given] });
      if (!problem?.rewrite || rewritten) break;
      rewritten = true;
      results.push(`Your last reply was:\n${turn.reply}\n${problem.rewrite}`);
    }
    const t = turn!;
    if (t.outcome === "stop") return { reply: "", exit: null, stopped: true, why: "", detail: "", label: name, used: used.order };
    for (const s of t.sources) {
      const known = o.savedReplies.find((r) => r.name.toLowerCase() === s.trim().toLowerCase());
      if (known && used.read.has("savedReplies")) used.sources.add(known.name);
    }
    given.push(...used.given);
    // The app, not the model, decides when the details are complete.
    const complete = config.capabilities.quote && config.details.every((d) => o.state.quote[d]);
    const exit = t.outcome === "not_sure" ? "not_sure" : complete && (used.quoteSaved || t.outcome === "quote_ready") ? done : null;
    const label = usedLabel(used);
    return {
      reply: t.reply.trim(),
      exit,
      why: t.reason.replace(/\s+/g, " ").trim().slice(0, 120),
      detail: describeUsed(used, config.details, o.state.quote),
      label: name === "Agent" && label ? `Agent · ${label}` : name,
      photoId: used.photoId,
      used: used.order,
    };
  };

  const r = await walk(o.graph, {
    onStep: o.onStep,
    stop: () => latest.some((t) => asksFor(t) === "stop"),
    // While they wait for the team, the same "closed" or "passed on" line once is enough.
    said: (text) => !!o.waiting && !!text.trim() && o.items.some((i) => i.fromPage && i.text.includes(text.trim())),
    condition(n) {
      const c = n.config;
      if (c.test === "asks_person") {
        return latest.some((t) => asksFor(t) === "person") ? { yes: true, detail: "Yes", reason: "asked for a person" } : { yes: false, detail: "No" };
      }
      if (c.test === "business_hours") {
        const yes = o.pretendOpen ?? inHours(o.now, o.tz, c.hours);
        const time = new Intl.DateTimeFormat("en-US", { timeZone: o.tz, hour: "numeric", minute: "2-digit" }).format(o.now);
        return { yes, detail: `${yes ? "Yes" : "No"} (${o.pretendOpen === undefined ? time : "pretended"})` };
      }
      if (c.test === "first_message") {
        const yes = !o.items.some((i) => i.fromPage) && latest.length === o.items.length && o.repliesToday === 0;
        return { yes, detail: yes ? "Yes" : "No" };
      }
      if (c.test === "keywords") {
        const hit = latest.map((t) => hasKeyword(t, c.keywords)).find(Boolean);
        return hit ? { yes: true, detail: `Yes: ${hit}` } : { yes: false, detail: "No" };
      }
      const yes = o.state.tags.some((t) => t.toLowerCase() === c.tag.toLowerCase());
      return { yes, detail: yes ? "Yes" : "No" };
    },
    savedReply(n) {
      const s = o.savedReplies.find((x) => x.id === n.config.replyId);
      if (s) given.push(s.text);
      return s ? { text: s.text, name: s.name } : null;
    },
    agent: (n) => agent(n.config, "Agent", "quote_ready"),
    async collect(n) {
      const a = await agent(
        {
          instructions: `Only collect these details, then stop: ${n.config.details.join(", ")}. If they ask something else, answer it only when you were given the answer.`,
          capabilities: { savedReplies: true, pageData: false, quote: true, photo: false, note: false, tag: false, handover: true },
          model: n.config.model,
          repliesPerChat: 50,
          details: n.config.details,
        },
        "Collect details",
        "complete",
      );
      // This step has one way out. When it can't go on, a person does.
      return a.exit === "not_sure" ? { ...a, exit: "not_sure", reason: a.reason ?? "not sure of the answer" } : a;
    },
    tag: async (n) => void (await addTag(o, n.config.tag)),
    note: async (n) => void (await addNote(o, n.config.text, 500)),
    async summary() {
      if (!Object.keys(o.state.quote).length) return;
      await addNote(o, quoteSummary(o.state.quote, o.graph.nodes.flatMap((n) => (n.kind === "agent" || n.kind === "collect" ? n.config.details : []))), 500);
      // The next order starts from nothing.
      o.state.quote = {};
      await o.effects.saveQuote({});
    },
  });

  const held = r.reply ? replyProblem(r.reply, { persona: usage.provider ? (o.settings?.persona ?? "") : "", sources: [...given, handoverLines(o.graph)] }) : null;
  if (r.reply && !held && o.openingLine) r.reply = `${o.openingLine}\n\n${r.reply}`;
  return { ...r, held, ...usage };
}

const handoverLines = (g: Graph) => g.nodes.map((n) => (n.kind === "handover" ? n.config.message : "")).join("\n");
