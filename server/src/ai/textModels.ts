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
  /** One short sentence for the list. */
  summary: string;
  description: string;
  /** "$0.75 in · $3.75 out" per 1M tokens; null when the list has no price. */
  price: string | null;
  /** Only when both prices are listed as zero, never when they are missing. */
  free: boolean;
  /** Free models only: what the list says about the provider using the text. */
  privacy: "trains" | "unclear" | null;
  /** Shown first in the picker, with this note. */
  recommended: string | null;
}

/** Picked on price and the makers' descriptions, in this order. */
const RECOMMENDED: Record<string, string> = {
  "openai/gpt-6-luna": "Low cost.",
  "anthropic/claude-haiku-5.5": "Low cost.",
  "anthropic/claude-sonnet-5.6": "Larger model, higher price.",
};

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

/** First sentence, without the "Model X is" that repeats the name above it. */
function summarise(name: string, text: string): string {
  const first = text.trim().split(/(?<=[.!?])\s/)[0] ?? "";
  const cut = first.toLowerCase().startsWith(`${name.toLowerCase()} is `) ? first.slice(name.length + 4) : first;
  const s = cut.charAt(0).toUpperCase() + cut.slice(1);
  return s.length > 120 ? `${s.slice(0, 117).trimEnd()}…` : s;
}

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
    summary: summarise(name, description),
    description,
    price: tIn === null || tOut === null ? null : `${perMillion(tIn)} in · ${perMillion(tOut)} out`,
    free,
    privacy: !free ? null : TRAINS.test(description) ? "trains" : m.no_training === "all" ? null : "unclear",
    recommended: RECOMMENDED[id] ?? null,
  };
}

const order = Object.keys(RECOMMENDED);
const rank = (m: TextModel) => (m.recommended ? order.indexOf(m.id) : order.length);

export interface TextModelList {
  models: TextModel[];
  /** Ids the Gateway still offers but the picker leaves out, so a saved one isn't called gone. */
  others: string[];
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
      const list = { models, others: data.map((m) => String(m.id)).filter((id) => !listed.has(id)) };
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
