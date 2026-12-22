/** Hashtags as typed, cleaned the way the server checks them; the AI label is added last when it's on. */
export function postHashtags(tagsText: string, aiLabel: boolean): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...tagsText.split(/[\s,]+/), ...(aiLabel ? ["#AIGenerated"] : [])]) {
    const body = raw.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (body && !seen.has(body.toLowerCase())) {
      seen.add(body.toLowerCase());
      out.push(`#${body}`);
    }
  }
  return out.slice(0, 12);
}
