import { z } from "zod";
import type { ProviderOverride } from "./providers.js";
import { AiError, getProvider } from "./providers.js";

/** Longest single caption rule. The web form checks the same limit (MAX_RULE_CHARS in PageSettingsPane.vue). */
export const MAX_RULE_CHARS = 1000;
export const MAX_RULES = 10;
export const MAX_INSTRUCTION_CHARS = 12_000;

export type PolishKind = "instruction" | "rules";

const Polished = z.object({
  polished: z.string().describe("The polished text, complete, ready to replace the original."),
});

const COMMON = `You polish text that the owner of a Facebook Page wrote to steer another AI that writes captions.
Keep the author's meaning, every requirement, and every name, @handle, #hashtag, link, number and example exactly as written.
Fix grammar and spelling, remove repetition, and make each sentence clear and direct. Prefer short sentences.
Do not add new requirements, facts, claims or examples, and do not drop any. Do not explain your changes.
Keep the author's language and their formatting: if they use Markdown (headings, **bold**, lists), keep it; if they write plain text, stay plain.
Keep any Unicode-styled characters (for example 𝗯𝗼𝗹𝗱 or subscripts) exactly as they are.`;

const SYSTEM: Record<PolishKind, string> = {
  instruction: `${COMMON}
This is a system instruction addressed to the caption-writing AI as "You". Keep its sections and order. Stay within about the same length.`,
  rules: `${COMMON}
These are hard rules, one per line. Return one rule per line, in the same order, with no bullets, numbers or blank lines.
Return at most ${MAX_RULES} rules, each under ${MAX_RULE_CHARS} characters. Do not merge or split rules unless one line clearly holds two unrelated rules and there is room.`,
};

/** Rewrites the owner's prompt text for clarity without changing what it asks for. */
export async function polishText(kind: PolishKind, text: string, override?: ProviderOverride | null, signal?: AbortSignal, pageId?: string | null) {
  const provider = await getProvider("Text polish", override, pageId);
  const result = await provider.generateJson({
    system: SYSTEM[kind],
    prompt: `Polish this ${kind === "rules" ? "list of rules" : "instruction"}:\n\n${text}`,
    schema: Polished,
    effort: "low",
    signal,
  });
  let polished = result.polished.replace(/\r\n/g, "\n").trim();
  if (kind === "rules") {
    const lines = polished
      .split("\n")
      .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
      .filter(Boolean);
    if (lines.length > MAX_RULES || lines.some((l) => l.length > MAX_RULE_CHARS))
      throw new AiError(`The AI returned more than ${MAX_RULES} rules or a rule that is too long. Try again.`);
    polished = lines.join("\n");
  }
  if (polished.length < Math.min(10, text.trim().length)) throw new AiError("The AI returned text that is too short to use. Try again.");
  return { text: polished.slice(0, MAX_INSTRUCTION_CHARS), provider: provider.label };
}
