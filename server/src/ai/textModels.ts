/**
 * The text models a person can pick for captions, notes and ideas: AI Gateway's public list, cached for a day and cut to
 * models that return text only and can answer in the JSON shape generateJson asks for. Image, video and audio models,
 * batch versions, retired models and content filters are left out.
 */
const GATEWAY_MODELS = "https://ai-gateway.vercel.sh/v1/models";
const DAY = 24 * 60 * 60 * 1000;

export interface TextModel {
  id: string;
  name: string;
  owner: string;
  description: string;
  /** Per 1M tokens, like "$0.75"; null when the list has no price. */
  price: { in: string; out: string } | null;
  /** Only when both prices are listed as zero, never when they are missing. */
  free: boolean;
  /** Free models only: what the list says about the provider using the text. */
  privacy: "trains" | "unclear" | null;
  /** Shown first in the picker. */
  recommended: boolean;
}

/** Picked on price and the makers' descriptions, in this order. */
const RECOMMENDED = ["openai/gpt-6-luna", "anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.6"];

const price = (v: unknown): number | null => {
  const n = typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};
/** Two decimals, or three for prices under a cent-and-a-bit that would lose their meaning. */
const perMillion = (v: number) => {
  const d = v * 1e6;
  const digits = d > 0 && d < 0.1 ? 3 : 2;
  const r = Number(d.toFixed(digits));
  return `$${Number.isInteger(r) ? r : r.toFixed(digits).replace(/(\.\d\d)0$/, "$1")}`;
};

/** The description says the provider keeps prompts or may learn from them. */
const TRAINS = /\b(retain|train|improve)[^.]*\b(prompts?|outputs?|responses?|data)\b|\b(prompts?|outputs?|responses?)\b[^.]*\b(retained|train|improve)/i;

export function toTextModel(m: Record<string, unknown>): TextModel | null {
  const id = typeof m.id === "string" ? m.id : "";
  const tags = Array.isArray(m.tags) ? (m.tags as unknown[]) : [];
  const output = (m.modalities as { output?: unknown } | undefined)?.output;
  const textOnly = Array.isArray(output) && output.length === 1 && output[0] === "text";
  if (!id.includes("/") || m.type !== "language" || !textOnly || !tags.includes("structured-output")) return null;
  if (id.endsWith("-batch") || id.includes("safeguard") || m.deprecated_at) return null;
  const p = (m.pricing ?? {}) as Record<string, unknown>;
  const tIn = price(p.input);
  const tOut = price(p.output);
  const free = tIn === 0 && tOut === 0;
  const name = typeof m.name === "string" && m.name ? m.name : id;
  const description = (typeof m.description === "string" ? m.description : "").replace(/\s+/g, " ").trim();
  return {
    id,
    name,
    owner: typeof m.owned_by === "string" ? m.owned_by : id.split("/")[0]!,
    description,
    price: tIn === null || tOut === null ? null : { in: perMillion(tIn), out: perMillion(tOut) },
    free,
    privacy: !free ? null : TRAINS.test(description) ? "trains" : m.no_training === "all" ? null : "unclear",
    recommended: RECOMMENDED.includes(id),
  };
}

const takesPhotos = (m: Record<string, unknown>) => {
  const input = (m.modalities as { input?: unknown } | undefined)?.input;
  return (Array.isArray(input) && input.includes("image")) || (Array.isArray(m.tags) && m.tags.includes("vision"));
};

/** How a model is asked to think as little as it can, in the Gateway's own terms. Null when the list doesn't say. */
export type LeastThinking = { effort: string } | { enabled: false };
export function leastThinking(m: Record<string, unknown>): LeastThinking | null {
  const options = Array.isArray(m.reasoning_options) ? (m.reasoning_options as { type?: unknown; values?: unknown }[]) : [];
  const levels = options.find((o) => o?.type === "effort")?.values;
  const effort = Array.isArray(levels) ? ["none", "minimal", "low"].find((l) => levels.includes(l)) : undefined;
  if (effort) return { effort };
  return options.some((o) => o?.type === "toggle") ? { enabled: false } : null;
}

const rank = (m: TextModel) => (m.recommended ? RECOMMENDED.indexOf(m.id) : RECOMMENDED.length);

export interface TextModelList {
  models: TextModel[];
  /** Ids the Gateway still offers but the picker leaves out, so a saved one isn't called gone. */
  others: string[];
  /** Whether each model takes photos, by id. */
  sees: Map<string, boolean>;
  /** How to ask each model to think as little as it can, by id. */
  least: Map<string, LeastThinking | null>;
}
let cache: { at: number; list: TextModelList } | null = null;
let inflight: Promise<TextModelList | null> | null = null;

/** Recommended first, then newest first. Null when the list can't be read and there is no earlier copy. Needs no credentials. */
export async function textModels(): Promise<TextModelList | null> {
  if (cache && Date.now() - cache.at < DAY) return cache.list;
  inflight ??= (async () => {
    try {
      const res = await fetch(GATEWAY_MODELS, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return cache?.list ?? null;
      const { data = [] } = (await res.json()) as { data?: Record<string, unknown>[] };
      const released = (m: Record<string, unknown>) => (typeof m.released === "number" ? m.released : 0);
      const models = data
        .sort((a, b) => released(b) - released(a))
        .map(toTextModel)
        .filter((m) => m !== null)
        .sort((a, b) => rank(a) - rank(b));
      if (!models.length) return cache?.list ?? null;
      const listed = new Set(models.map((m) => m.id));
      const list = { models, others: data.map((m) => String(m.id)).filter((id) => !listed.has(id)), sees: new Map(data.map((m) => [String(m.id), takesPhotos(m)])), least: new Map(data.map((m) => [String(m.id), leastThinking(m)])) };
      cache = { at: Date.now(), list };
      return list;
    } catch {
      return cache?.list ?? null; // keep yesterday's list rather than none
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
