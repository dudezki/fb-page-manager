import { z } from "zod";
import { isValidTimeZone } from "./analytics/time.js";

/**
 * Settings that belong to one Facebook Page. Owner-only: never include these in /api/pages,
 * which contributors can read.
 */
export const PageSettingsFields = z.object({
  /** What the Page posts, e.g. "AI persona and lifestyle". Free text; the UI offers a list. */
  category: z.string().trim().max(80),
  /** Caption language. Empty means "same language as the operator's description". */
  language: z.string().trim().max(60),
  /** The voice of the Page: who is speaking and what they are like. */
  persona: z.string().trim().max(2000),
  /** persona: first person, as the persona. narrator: a studio or narrator voice about the content. */
  aiRole: z.enum(["persona", "narrator"]),
  audience: z.string().trim().max(300),
  /** default: follow the workspace caption instruction. custom: use systemInstruction below. */
  instructionMode: z.enum(["default", "custom"]),
  systemInstruction: z.string().trim().max(12_000),
  /** Set when the saved instruction started as an AI draft: when, and how many posts it read. */
  instructionDraft: z.object({ at: z.iso.datetime({ offset: true }), posts: z.number().int().min(0).max(100_000) }).nullable(),
  /** null follows the workspace provider and model. */
  aiProvider: z.enum(["anthropic", "ollama", "gateway"]).nullable(),
  aiModel: z.string().trim().max(100),
  /** null follows the workspace time zone. */
  timezone: z.string().trim().min(1).max(64).refine(isValidTimeZone, "Unknown time zone").nullable(),
});

/** The form while it is still being written: same fields, without the rule that a custom instruction must be filled in. */
export const PageSettingsFormSchema = PageSettingsFields.strict();

export const PageSettingsSchema = PageSettingsFields.strict().superRefine((s, ctx) => {
  if (s.instructionMode === "custom" && s.systemInstruction.length < 20) {
    ctx.addIssue({ code: "custom", path: ["systemInstruction"], message: "Write an instruction of at least 20 characters, or switch to the workspace default." });
  }
});
export type PageSettings = z.infer<typeof PageSettingsFields>;

export const defaultPageSettings = (): PageSettings => ({
  category: "",
  language: "",
  persona: "",
  aiRole: "narrator",
  audience: "",
  instructionMode: "default",
  systemInstruction: "",
  instructionDraft: null,
  aiProvider: null,
  aiModel: "",
  timezone: null,
});

/**
 * The persona and role of a Page as text for the caption AI. Empty when nothing is set,
 * so a Page without a persona behaves exactly as before.
 */
export function identityBlock(pageName: string, s: PageSettings): string {
  const lines: string[] = [];
  if (s.category) lines.push(`- Category: ${s.category}`);
  if (s.persona) lines.push(`- Persona: ${s.persona}`);
  if (s.persona || s.aiRole === "persona") {
    lines.push(
      s.aiRole === "persona"
        ? "- Voice: write in first person, as this persona speaking to their own followers."
        : "- Voice: write as a narrator or studio voice about the content, not as a character in it.",
    );
  }
  if (s.audience) lines.push(`- Audience: ${s.audience}`);
  if (s.language) lines.push(`- Language: write the caption in ${s.language}. This replaces any other language rule.`);
  if (!lines.length) return "";
  return `About this Page${pageName ? ` (${pageName})` : ""}:\n${lines.join("\n")}`;
}
