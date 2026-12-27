import { keepAiLabel } from "../motion/rules.js";
import { z } from "zod";
import type { Batch } from "../batches/repository.js";
import { identityBlock, type PageSettings } from "../pageSettingsSchema.js";
import { getSettings } from "../settings.js";
import { getProvider, type RequestRef } from "./providers.js";

export const CaptionResult = z.object({
  caption: z.string().describe("The caption text without hashtags. Paragraphs separated by a blank line."),
  hashtags: z.array(z.string()).describe("3 to 6 hashtags, each starting with #, no spaces."),
  checks: z
    .array(
      z.object({
        label: z.string().describe("Short name of the check, e.g. 'Hook before See more'."),
        passed: z.boolean(),
        note: z.string().describe("One short sentence explaining the result."),
      }),
    )
    .describe("Self-review against the system instruction: hook, search terms, honest claims, no engagement bait, comment prompt."),
});
export type CaptionResult = z.infer<typeof CaptionResult>;

export type Refinement = "shorter" | "stronger_hook";

const refinementText: Record<Refinement, string> = {
  shorter: "Rewrite the current caption about 40% shorter. Keep the hook, the key search terms and the comment question.",
  stronger_hook: "Rewrite the current caption with a stronger first line: more tension or curiosity, still honest. Keep the rest close to the original.",
};

export function normalizeHashtags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const body = raw.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (!body) continue;
    const tag = `#${body}`;
    if (seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
  }
  return out.slice(0, 8);
}

export interface CaptionContext {
  pageName?: string;
  pageRules?: string[];
  pageSettings?: PageSettings | null;
}

/** Who writes a movie's caption, the instruction they follow, and what they are told about the movie. */
export async function captionBrief(batch: Batch, opts: CaptionContext) {
  const settings = await getSettings();
  const ps = opts.pageSettings ?? null;
  const provider = await getProvider("Movie caption", ps, batch.pageId);
  // A Page's own instruction replaces the workspace one; its persona and role are added to either.
  const instruction = ps?.instructionMode === "custom" && ps.systemInstruction ? ps.systemInstruction : settings.systemInstruction;
  const identity = ps ? identityBlock(opts.pageName ?? "", ps) : "";
  const lines = [
    `Title: ${batch.title}`,
    `Format: ${batch.format === "reel" ? "Facebook Reel (vertical, short)" : "Regular Facebook video"}`,
    batch.durationSec ? `Length: ${Math.round(batch.durationSec)} seconds` : null,
    opts.pageName ? `Facebook Page: ${opts.pageName}` : null,
    opts.pageRules?.length ? `Page-specific rules:\n- ${opts.pageRules.join("\n- ")}` : null,
    "",
    "Operator's description:",
    batch.description.trim() || "(No description given. Work only from the title and say nothing you cannot support.)",
  ].filter((l): l is string => l !== null);
  return { provider, system: identity ? `${instruction}\n\n${identity}` : instruction, lines };
}

export async function generateCaption(batch: Batch, opts: CaptionContext & { refinement?: Refinement }) {
  const { provider, system, lines } = await captionBrief(batch, opts);

  if (opts.refinement && batch.caption) {
    lines.push("", "Current caption:", batch.caption, "", "Current hashtags: " + batch.hashtags.join(" "), "", refinementText[opts.refinement]);
  } else {
    lines.push("", "Write the caption, hashtags and self-review checks.");
  }

  let request: RequestRef | null = null;
  const result = await provider.generateJson({
    system,
    prompt: lines.join("\n"),
    schema: CaptionResult,
    effort: "medium",
    onRequest: (r) => (request = r),
  });
  return {
    caption: result.caption.trim(),
    // A label someone turned on stays through every caption rewrite. It is never added here.
    hashtags: keepAiLabel(normalizeHashtags(result.hashtags), batch.hashtags),
    checks: result.checks.slice(0, 8),
    provider: provider.label,
    /** What to rate; null when the provider's requests aren't recorded (Ollama). */
    request: request as RequestRef | null,
  };
}

