import { request } from "../api";
import type { IconName } from "../components/Icon.vue";
import type { PostLine } from "./postAutomationApi";

/** Inbox automation API and the workflow's shape. Mirrors server/src/automation/graph.ts and routes/automation.ts. */

export type Mode = "off" | "test" | "on";
export type NodeKind = "trigger" | "condition" | "agent" | "saved_reply" | "collect" | "tag" | "note" | "handover";
export type Exit = "next" | "yes" | "no" | "quote_ready" | "not_sure" | "complete";
/** What the customer sees while an Agent answers. The app shows these; the AI doesn’t choose them. */
export type Sign = "seen" | "typing";
/** Facebook accepted it, refused it, or the Page is in Test and it was only noted. */
export type SignState = "shown" | "refused" | "test";
export type Signs = Partial<Record<Sign, SignState>>;
export type Capability = Sign | "savedReplies" | "pageData" | "quote" | "photo" | "note" | "tag";

export interface AgentConfig {
  instructions: string;
  /** `handover` is always on and never drawn: handing over is the way out "Not sure", not something an Agent uses. */
  capabilities: Record<Capability, boolean> & { handover: true };
  model: string;
  repliesPerChat: number;
  details: string[];
}
export type ConditionTest = "asks_person" | "business_hours" | "first_message" | "keywords" | "has_tag";
export interface ConditionConfig {
  test: ConditionTest;
  hours: { days: number[]; from: string; to: string };
  keywords: string[];
  tag: string;
}
interface Configs {
  trigger: Record<string, never>;
  condition: ConditionConfig;
  agent: AgentConfig;
  saved_reply: { replyId: string | null; name: string; thenWait: boolean };
  collect: { details: string[]; model: string };
  tag: { tag: string };
  note: { text: string };
  handover: { message: string; summary: boolean };
}
export type StepOf<K extends NodeKind> = { id: string; x: number; y: number; kind: K; config: Configs[K] };
export type Step = { [K in NodeKind]: StepOf<K> }[NodeKind];
export interface Connector {
  from: string;
  exit: Exit;
  to: string;
}
export interface Graph {
  nodes: Step[];
  edges: Connector[];
}
export interface Problem {
  nodeId: string | null;
  message: string;
}
export interface Paused {
  at: string;
  /** Null: the assistant paused itself, for `reason`. */
  by: string | null;
  reason: string | null;
}
export interface AutomationSettings {
  repliesPerPage: number;
  quietHours: 0 | 12 | 24 | 72;
  openingLine: string;
}
export interface Version {
  id: string;
  live: boolean;
  deployedAt: string;
}

export interface OverviewPage {
  id: string;
  name: string;
  pictureUrl: string | null;
  receives: boolean;
  mode: Mode;
  paused: Paused | null;
  repliesToday: number;
  waiting: number;
  monthCostUsd: number | null;
  lastReplyAt: string | null;
  posts: PostLine;
}
export interface AutomationDetail {
  page: { id: string; name: string; pictureUrl: string | null };
  mode: Mode;
  paused: Paused | null;
  settings: AutomationSettings;
  draft: Graph | null;
  changes: number;
  versions: Version[];
  problems: Problem[];
  receives: boolean;
  savedReplies: { id: string; name: string }[];
  timezone: string;
  ai: { provider: "anthropic" | "ollama" | "gateway"; model: string; name: string };
  canSend: boolean;
}

/** A ready-made workflow. */
export interface Template {
  id: string;
  name: string;
  about: string;
  graph: Graph;
}

export interface PathStep {
  id: string;
  kind: NodeKind;
  title: string;
  detail: string;
  /** Missing on runs from before this was kept. */
  ms?: number;
  signs?: Signs;
  /** On runs from before signs were kept: "Seen" or "typing…", in words. */
  shown?: string;
  /** What an Agent used, in order. Missing on older runs. */
  used?: Capability[];
}
export type Outcome = "sent" | "test" | "handover" | "not_sent" | "skipped" | "failed";
export interface ActivityRow {
  id: string;
  type: "run" | "event";
  at: string;
  threadId: string | null;
  who: string;
  mode: Mode | null;
  outcome: Outcome | null;
  event: "pause" | "resume" | "take_over" | "give_back" | "mode" | "deploy" | "rollback" | null;
  contributor: boolean;
  reason: string | null;
  why: string | null;
  step: string | null;
  reply: string | null;
  provider: string | null;
  costUsd: number | null;
  tokens: number | null;
  path: PathStep[];
  message: string | null;
  answeredInMs: number | null;
}
export type ActivityFilter = "all" | "handover" | "not_sent" | "failed";
export type ActivityRange = "today" | "7d" | "30d";
export interface Activity {
  rows: ActivityRow[];
  total: number;
  page: number;
  pageSize: number;
  totals: Record<Outcome, number> & { cost: number | null };
}

export interface ChatState {
  notes: string;
  tags: string[];
  quote: Record<string, string>;
}
export interface PlaygroundResult {
  reply: string | null;
  /** Why the reply would not be sent. */
  held: string | null;
  handedOver: string | null;
  path: PathStep[];
  notReached: NodeKind[];
  state: ChatState;
  model: string | null;
  costUsd: number | null;
  ms: number;
}
export interface AssistantState {
  mode: Mode;
  paused: Paused | null;
}

/** One message going through the workflow, or done. */
export interface RunView {
  id: string;
  threadId: string;
  who: string;
  message: string | null;
  at: string;
  mode: Mode;
  path: PathStep[];
  /** The step it is on, and for how long. */
  stepId: string | null;
  stepMs: number;
  /** What the Agent it is on has used so far. */
  using: Capability[];
  /** What the customer sees while that Agent answers. */
  signs: Signs;
  finished: boolean;
  finishedAt: string | null;
  /** Null once finished: a newer message answers for this one. */
  outcome: Outcome | null;
  reason: string | null;
  reply: string | null;
  provider: string | null;
  costUsd: number | null;
}
export interface LiveWorkflow {
  id: string;
  graph: Graph;
  deployedAt: string;
}
/** `snapshot`: the workflow and all that shaped the answer, as it was then. Null on older runs. */
export interface PastRun extends RunView {
  snapshot: { deployedAt: string; graph: Graph; model: string } | null;
}

const enc = encodeURIComponent;
const at = (pageId: string, path = "") => `/api/pages/${enc(pageId)}/automation${path}`;

export const automationApi = {
  overview: () => request<{ pages: OverviewPage[] }>("GET", "/api/automation"),
  pauseAll: () => request<{ pages: OverviewPage[] }>("POST", "/api/automation/pause-all", {}),
  get: (pageId: string) => request<AutomationDetail>("GET", at(pageId)),
  templates: (pageId: string) => request<{ templates: Template[] }>("GET", at(pageId, "/templates")),
  /** Makes a template the draft. `replace`: over the draft there is. */
  start: (pageId: string, template: string, replace: boolean) => request<AutomationDetail>("POST", at(pageId, "/starter"), { template, replace }),
  saveDraft: (pageId: string, graph: Graph) => request<{ changes: number; problems: Problem[] }>("PUT", at(pageId, "/draft"), { graph }),
  discardDraft: (pageId: string) => request<AutomationDetail>("DELETE", at(pageId, "/draft")),
  deploy: (pageId: string) => request<AutomationDetail>("POST", at(pageId, "/deploy"), {}),
  rollBack: (pageId: string, versionId: string) => request<AutomationDetail>("POST", at(pageId, "/rollback"), { versionId }),
  setMode: (pageId: string, mode: Mode) => request<AutomationDetail>("PUT", at(pageId, "/mode"), { mode }),
  saveSettings: (pageId: string, s: AutomationSettings) => request<AutomationDetail>("PUT", at(pageId, "/settings"), s),
  playground: (pageId: string, body: { messages: { fromPage: boolean; text: string }[]; state: ChatState; asIf: "now" | "open" | "closed" }, signal: AbortSignal) =>
    request<PlaygroundResult>("POST", at(pageId, "/playground"), body, signal),
  instructions: (pageId: string, body: { current: string; config: Pick<AgentConfig, "capabilities" | "details"> }, signal: AbortSignal) =>
    request<{ text: string; sources: string[]; model: string; costUsd: number | null }>("POST", at(pageId, "/instructions"), body, signal),
  prompt: (pageId: string, config: AgentConfig) => request<{ system: string; prompt: string }>("POST", at(pageId, "/prompt"), { config }),
  activity: (pageId: string, o: { filter: ActivityFilter; range: ActivityRange; q: string; page: number }) =>
    request<Activity>("GET", at(pageId, `/activity?${new URLSearchParams({ filter: o.filter, range: o.range, q: o.q, page: String(o.page) })}`)),
  watch: (pageId: string, o: { run?: string; workflow?: string }) => {
    const known = Object.entries(o).filter((x): x is [string, string] => !!x[1]);
    return request<AssistantState & { run: RunView | null; newestId: string | null; workflow: LiveWorkflow | null }>("GET", at(pageId, `/watch?${new URLSearchParams(known)}`));
  },
  run: (pageId: string, runId: string) => request<PastRun>("GET", at(pageId, `/runs/${enc(runId)}`)),
  // Everyone who answers on the Page:
  state: (pageId: string) => request<AssistantState>("GET", at(pageId, "/state")),
  pause: (pageId: string) => request<AssistantState>("POST", at(pageId, "/pause"), {}),
  resume: (pageId: string) => request<AssistantState>("POST", at(pageId, "/resume"), {}),
};

// ---- Words and figures ---------------------------------------------------------------------------

/** One reply's cost, to a tenth of a cent. Null when the provider reports no price. */
export const replyCost = (n: number | null) => (n === null ? null : n === 0 ? "Free" : n < 0.0005 ? "<$0.001" : `$${n.toFixed(3)}`);
/** "Vercel AI Gateway (anthropic/claude-haiku-5-5)" → "Claude Haiku 5.5". Same as server/src/automation/modelName.ts. */
export function modelName(label: string) {
  const id = (/\(([^()]+)\)\s*$/.exec(label)?.[1] ?? label).split("/").at(-1)!;
  return id
    .replace(/(\d)-(?=\d\b)/g, "$1.")
    .split(/[-_:]/)
    .map((w) => (/^gpt$/i.test(w) ? "GPT" : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}
/** Whose model it is, for its logo: "Vercel AI Gateway (openai/gpt-6-luna)" or "openai/gpt-6-luna" → "openai". Empty when unknown. */
export function makerOf(label: string) {
  const id = /\(([^()]+)\)\s*$/.exec(label)?.[1] ?? label;
  return id.includes("/") ? id.split("/")[0]! : /^claude/i.test(id) ? "anthropic" : "";
}
export const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
export const shortDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();
/** "9:14 AM" today, "3 Dec, 9:14 AM" before. */
export const clockOrDay = (iso: string) => (isToday(iso) ? clock(iso) : `${shortDay(iso)}, ${clock(iso)}`);
/** "Paused by Ana, 9:14 AM"; or why it paused itself. */
export const pausedLine = (p: Paused) => (p.by ? `Paused by ${p.by.split(/\s+/)[0]}, ${clockOrDay(p.at)}` : `Paused itself: ${p.reason ?? "a limit was reached"}`);

// ---- The workflow --------------------------------------------------------------------------------

export const KIND: Record<NodeKind, { label: string; icon: IconName }> = {
  trigger: { label: "Trigger", icon: "message" },
  condition: { label: "Condition", icon: "split" },
  agent: { label: "Agent", icon: "wand" },
  saved_reply: { label: "Saved reply", icon: "list" },
  collect: { label: "Collect details", icon: "edit" },
  tag: { label: "Tag", icon: "tag" },
  note: { label: "Note", icon: "edit" },
  handover: { label: "Hand over", icon: "user" },
};
export const EXIT_LABEL: Record<Exit, string> = { next: "", yes: "Yes", no: "No", quote_ready: "Quote ready", not_sure: "Not sure", complete: "Complete" };
/**
 * What an Agent can use, in the order it is drawn. `log` is how the server words it in a run's log, the only record of
 * what was used on older runs; null for a sign, which is kept apart.
 */
export const CAPABILITY: Record<Capability, { name: string; icon: IconName; about: string; doing: string; log: string | null }> = {
  seen: { name: "Seen", icon: "eye", about: "Shows “Seen” when the Agent takes a message", doing: "", log: null },
  typing: { name: "Typing", icon: "typing", about: "Shows “typing…” while the Agent writes", doing: "", log: null },
  savedReplies: { name: "Saved replies", icon: "list", about: "Answers from your saved replies", doing: "Reading saved replies", log: "Answer from saved replies" },
  pageData: { name: "Page data", icon: "chart", about: "Answers from what your Page says about itself", doing: "Reading Page data", log: "Answer from Page data" },
  quote: { name: "Quote details", icon: "coins", about: "Collects details before it hands over", doing: "Saving quote details", log: "Collect quote details" },
  note: { name: "Notes", icon: "edit", about: "Writes a note on the customer for the team", doing: "Writing a note", log: "Write a note on the customer" },
  tag: { name: "Tags", icon: "tag", about: "Puts tags on the chat", doing: "Tagging the chat", log: "Tag the chat" },
  photo: { name: "Photos", icon: "image", about: "Sends a photo from Assets when it helps", doing: "Looking for a photo", log: "Send a photo from Assets" },
};
export const CAPABILITIES = Object.keys(CAPABILITY) as Capability[];
/** What is open beside the canvas for the selected Agent instead of the Agent itself. */
export type Part = Capability | "add";
export type AgentStep = Extract<Step, { kind: "agent" }>;
export const capabilitiesOf = (s: Step) => (s.kind === "agent" ? CAPABILITIES.filter((c) => s.config.capabilities[c]) : []);
export const usedIn = (p: PathStep): Capability[] => p.used ?? (p.kind === "agent" ? CAPABILITIES.filter((c) => CAPABILITY[c].log && p.detail.includes(CAPABILITY[c].log)) : []);
/** "Seen, then typing…": the signs of a run that ended like this. */
export const signsLine = (path: PathStep[], as: SignState) =>
  [path.some((p) => p.signs?.seen === as) && "Seen", path.some((p) => p.signs?.typing === as) && "typing…"].filter(Boolean).join(", then ");
/** These match set words, so they miss typos and other wordings. Older workflows may have them; new steps can't: an Agent decides. */
export const WORD_TESTS: ConditionTest[] = ["asks_person", "keywords"];
export const TESTS: Record<ConditionTest, string> = {
  asks_person: "Asks for a person",
  business_hours: "In business hours",
  first_message: "First message of the chat",
  keywords: "Mentions a keyword",
  has_tag: "Has a tag",
};

export function exitsOf(s: Step): Exit[] {
  if (s.kind === "condition") return ["yes", "no"];
  if (s.kind === "agent") return s.config.capabilities.quote ? ["quote_ready", "not_sure"] : ["not_sure"];
  if (s.kind === "collect") return ["complete"];
  return s.kind === "handover" ? [] : ["next"];
}
/** The way out drawn on the right side of a card; the others leave from the bottom. An Agent's all leave from its right. */
export const sideExit = (s: Step): Exit | null => (s.kind === "condition" ? (s.config.test === "asks_person" ? "yes" : "no") : null);

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function hour(t: string) {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}
/** "Mon to Sat, 8 AM to 9 PM". */
export function hoursLine(h: ConditionConfig["hours"]) {
  const d = [1, 2, 3, 4, 5, 6, 0].filter((x) => h.days.includes(x)); // the week from Monday
  const order = [1, 2, 3, 4, 5, 6, 0];
  const run = d.length > 2 && order.indexOf(d.at(-1)!) - order.indexOf(d[0]!) === d.length - 1;
  const days = d.length === 7 ? "Every day" : run ? `${DAYS[d[0]!]} to ${DAYS[d.at(-1)!]}` : d.map((x) => DAYS[x]).join(", ") || "No days";
  return `${days}, ${hour(h.from)} to ${hour(h.to)}`;
}

/** A card's title, what the step does, and the smaller line under it. */
export function describe(s: Step, ctx: { modelOf: (id: string) => string }): { title: string; sub: string } {
  switch (s.kind) {
    case "trigger":
      return { title: "New Messenger message", sub: "Within 24 hours" };
    case "condition": {
      const c = s.config;
      if (c.test === "keywords") return { title: c.keywords.length ? `Mentions ${c.keywords.slice(0, 3).join(", ")}${c.keywords.length > 3 ? "…" : ""}?` : "Mentions a keyword?", sub: "" };
      if (c.test === "has_tag") return { title: c.tag ? `Tagged “${c.tag}”?` : "Has a tag?", sub: "" };
      return { title: `${TESTS[c.test]}?`, sub: c.test === "business_hours" ? hoursLine(c.hours) : "" };
    }
    case "agent":
      return { title: "Answer as the Page", sub: ctx.modelOf(s.config.model) };
    case "saved_reply":
      return { title: s.config.name ? `“${s.config.name}”` : "Choose a saved reply", sub: s.config.thenWait ? "Saved reply, then waits" : "Saved reply" };
    case "collect":
      return { title: "Collect details", sub: s.config.details.join(", ") || "No details yet" };
    case "tag":
      return { title: "Tag the chat", sub: s.config.tag || "No tag yet" };
    case "note":
      return { title: "Write a note", sub: s.config.text || "Nothing written yet" };
    case "handover":
      return { title: "Hand over", sub: s.config.summary ? "With a summary in the notes" : "To the team" };
  }
}
/** Both on one line, where a step is named among others. */
export const nameOf = (s: Step, ctx: { modelOf: (id: string) => string }) => Object.values(describe(s, ctx)).filter(Boolean).join(" · ");

export const DEFAULT_DETAILS = ["Item", "Quantity", "Delivery city", "Date", "Mobile number"];
const HANDOVER_LINE = "I’ve passed this to our team. They’ll reply to you here.";

export function newStep(kind: Exclude<NodeKind, "trigger">, x: number, y: number): Step {
  const place = { id: crypto.randomUUID().slice(0, 8), x: Math.round(x), y: Math.round(y) };
  switch (kind) {
    case "condition":
      return { ...place, kind, config: { test: "business_hours", hours: { days: [1, 2, 3, 4, 5, 6], from: "08:00", to: "21:00" }, keywords: [], tag: "" } };
    case "agent":
      return {
        ...place,
        kind,
        config: { instructions: "", capabilities: { seen: true, typing: true, savedReplies: true, pageData: true, quote: false, photo: false, note: false, tag: false, handover: true }, model: "", repliesPerChat: 6, details: [...DEFAULT_DETAILS] },
      };
    case "saved_reply":
      return { ...place, kind, config: { replyId: null, name: "", thenWait: false } };
    case "collect":
      return { ...place, kind, config: { details: [...DEFAULT_DETAILS], model: "" } };
    case "tag":
      return { ...place, kind, config: { tag: "" } };
    case "note":
      return { ...place, kind, config: { text: "" } };
    case "handover":
      return { ...place, kind, config: { message: HANDOVER_LINE, summary: false } };
  }
}
export const canDelete = (s: Step) => s.kind !== "trigger";
