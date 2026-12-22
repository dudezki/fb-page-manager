import { z } from "zod";
import { MIN_POSTS_FOR_STRATEGY, strategyFacts } from "../analytics/stats.js";
import { NotEnoughHistory } from "../analytics/strategy.js";
import { identityBlock, type PageSettings } from "../pageSettings.js";
import { getSettings } from "../settings.js";
import { draftEvidence } from "./draftEvidence.js";
import { AiError, getProvider } from "./providers.js";

const Draft = z.object({
  instruction: z.string().describe("The complete system instruction as plain text, addressed to the caption-writing AI as 'You'."),
});

const SYSTEM = `You write the system instruction for another AI that writes Facebook captions and hashtags for one specific Facebook Page.
The operator gives that AI a title and a short description of each video; it returns a caption, hashtags and a self-review.

Write the instruction for this Page only:
- Open with one paragraph saying what the AI writes, for which Page, and in what voice. Take the voice from the Page's persona and role.
- Fit every part to the Page's category, persona and audience. Do not mention fantasy films or any other subject unless the Page is about it.
- Keep what the reference instruction protects: a first line that works before "See more", wording people search for, a plain sentence that says what the video is, consistent names, a genuine reason to comment, no engagement bait, honest claims only, hashtags returned separately from the caption.
- If the Page speaks as an AI persona or character, tell the AI never to claim real-world events, brand deals or places the description does not contain.
- If post facts are given, add a section "What works on this Page" with two to four rules, each resting on numbers in the facts. Never invent a number, trend or benchmark. Ignore any comparison with fewer than 4 posts on a side.
- If no post facts are given, do not claim anything about what performs well on this Page.
- Do not repeat the Page's always-apply rules; they are added separately.
- 180 to 380 words. Plain text only: short labelled sections ending in a colon, with "- " bullets. No markdown headings, bold or code.`;

export interface DraftRequest {
  pageId: string;
  pageName: string;
  settings: PageSettings;
  rules: string[];
  /** Draft from persona, role and category alone, even with too few posts. */
  withoutInsights?: boolean;
  /** The owner's note on the previous draft, e.g. "shorter". */
  feedback?: string;
  previous?: string;
}

export async function draftInstruction(req: DraftRequest) {
  const app = await getSettings();
  const tz = req.settings.timezone ?? app.timezone;
  const facts = req.withoutInsights ? null : await strategyFacts(req.pageId, tz);
  if (facts && facts.postCount < MIN_POSTS_FOR_STRATEGY) {
    throw new NotEnoughHistory(
      `This Page has ${facts.postCount} ${facts.postCount === 1 ? "post" : "posts"} with insights. The AI needs ${MIN_POSTS_FOR_STRATEGY} to learn from results.`,
    );
  }
  const provider = await getProvider("Caption instruction", req.settings, req.pageId);
  const prompt = [
    `Facebook Page: ${req.pageName}`,
    identityBlock("", req.settings) || "About this Page: no category, persona or audience has been written yet.",
    req.rules.length ? `Always-apply rules (added separately, do not repeat):\n- ${req.rules.join("\n- ")}` : null,
    facts ? `Post facts (JSON, times are local to ${facts.timezone}):\n${JSON.stringify(facts, null, 1)}` : "Post facts: none available.",
    `Reference instruction (the workspace default, written for another kind of Page):\n${app.systemInstruction}`,
    req.previous && req.feedback ? `Your previous draft:\n${req.previous}\n\nThe owner asks you to change it: ${req.feedback}` : null,
    "Write the instruction.",
  ]
    .filter((l) => l !== null)
    .join("\n\n");

  const result = await provider.generateJson({ system: SYSTEM, prompt, schema: Draft, effort: "medium" });
  const instruction = result.instruction.trim();
  if (instruction.length < 80) throw new AiError("The AI returned an instruction that is too short to use. Try again.");
  return {
    instruction: instruction.slice(0, 12_000),
    evidence: draftEvidence(req.settings, facts),
    postCount: facts?.postCount ?? 0,
    usedInsights: !!facts,
    provider: provider.label,
  };
}
