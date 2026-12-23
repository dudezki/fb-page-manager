/** Reads money out of AI Gateway replies. */

export const amount = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
};

/** The cost in a generation lookup, whether or not it is wrapped in `data`. */
export function generationCost(json: unknown): number | null {
  const o = (json as { data?: unknown } | null)?.data ?? json;
  return amount((o as { total_cost?: unknown } | null)?.total_cost);
}

/** How long a request took, in a generation lookup. The two times overlap for a reply that wasn't streamed, so the longer one is the whole wait. */
export function generationMs(json: unknown): number | null {
  const o = ((json as { data?: unknown } | null)?.data ?? json) as { latency?: unknown; generation_time?: unknown } | null;
  const ms = Math.max(amount(o?.latency) ?? 0, amount(o?.generation_time) ?? 0);
  return ms > 0 ? Math.round(ms) : null;
}

/** The cost a chat completion reports, in any of the places AI Gateway puts it; null when it reports none. */
export function replyCost(json: unknown): number | null {
  const r = json as {
    usage?: { cost?: unknown };
    providerMetadata?: { gateway?: { cost?: unknown } };
    choices?: { message?: { provider_metadata?: { gateway?: { cost?: unknown } } } }[];
  } | null;
  return amount(r?.usage?.cost) ?? amount(r?.providerMetadata?.gateway?.cost) ?? amount(r?.choices?.[0]?.message?.provider_metadata?.gateway?.cost);
}
