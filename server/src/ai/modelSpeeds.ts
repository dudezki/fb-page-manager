/**
 * How fast each text model has been in the last hour, as Vercel measures it across all its customers. Read once per
 * model from AI Gateway's public endpoint list (no credentials), and kept for an hour.
 */
const MODELS = "https://ai-gateway.vercel.sh/v1/models";
const HOUR = 60 * 60 * 1000;
const AT_ONCE = 20;

export interface ModelSpeed {
  /** Time to the first word, from the quickest provider; null when it wasn't measured. */
  startMs: number | null;
  /** Writing speed of the fastest provider; null when it wasn't measured. */
  tokensPerSecond: number | null;
}

/** The best typical (p50) values among a model's providers. Null when the reply isn't an endpoint list. */
export function toModelSpeed(json: unknown): ModelSpeed | null {
  const endpoints = (json as { data?: { endpoints?: unknown } } | null)?.data?.endpoints;
  if (!Array.isArray(endpoints)) return null;
  const typical = (key: string) =>
    endpoints.map((e) => (e as Record<string, { p50?: unknown } | null> | null)?.[key]?.p50).filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  const starts = typical("latency_last_1h");
  const rates = typical("throughput_last_1h");
  return { startMs: starts.length ? Math.min(...starts) : null, tokensPerSecond: rates.length ? Math.max(...rates) : null };
}

const cache = new Map<string, { at: number; speed: ModelSpeed }>();
let inflight: Promise<void> | null = null;

/** Speeds by model id. A model whose reading failed is left out, which is not the same as "not measured". */
export async function modelSpeeds(ids: string[]): Promise<Record<string, ModelSpeed>> {
  const fresh = (id: string) => Date.now() - (cache.get(id)?.at ?? 0) < HOUR;
  if (inflight) await inflight;
  const due = ids.filter((id) => !fresh(id));
  if (due.length) {
    const stop = AbortSignal.timeout(15_000);
    const worker = async () => {
      for (let id = due.pop(); id && !stop.aborted; id = due.pop()) {
        try {
          const res = await fetch(`${MODELS}/${id.split("/").map(encodeURIComponent).join("/")}/endpoints`, { signal: AbortSignal.any([stop, AbortSignal.timeout(6000)]) });
          const speed = res.ok ? toModelSpeed(await res.json()) : null;
          if (speed) cache.set(id, { at: Date.now(), speed });
        } catch {
          /* left out until the next visit */
        }
      }
    };
    inflight = Promise.all(Array.from({ length: AT_ONCE }, worker)).then(() => {
      inflight = null;
    });
    await inflight;
  }
  return Object.fromEntries(ids.filter(fresh).map((id) => [id, cache.get(id)!.speed]));
}
