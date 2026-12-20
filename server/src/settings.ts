import { z } from "zod";
import { DEFAULT_SYSTEM_INSTRUCTION } from "./ai/instruction.js";
import { config } from "./config.js";
import { isValidTimeZone } from "./analytics/time.js";
import { one, q } from "./db.js";

export const SettingsSchema = z.object({
  aiProvider: z.enum(["anthropic", "ollama", "gateway"]),
  anthropicModel: z.string().trim().min(1).max(100),
  ollamaModel: z.string().trim().max(100),
  /** Vercel AI Gateway model id, "creator/model". */
  gatewayModel: z.string().trim().max(100),
  systemInstruction: z.string().trim().min(20).max(12_000),
  timezone: z.string().trim().min(1).max(64).refine(isValidTimeZone, "Unknown time zone"),
});
export type AppSettings = z.infer<typeof SettingsSchema>;

const defaults = (): AppSettings => ({
  aiProvider: config.ai.defaultProvider,
  anthropicModel: config.ai.anthropicModel,
  ollamaModel: config.ai.ollamaModel,
  gatewayModel: config.ai.gatewayModel,
  systemInstruction: DEFAULT_SYSTEM_INSTRUCTION,
  timezone: "UTC",
});

export async function getSettings(): Promise<AppSettings> {
  const row = await one<{ value: unknown }>("SELECT value FROM settings WHERE key = 'app'");
  const stored = SettingsSchema.partial().safeParse(row?.value ?? {});
  return { ...defaults(), ...(stored.success ? stored.data : {}) };
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const next = SettingsSchema.parse({ ...(await getSettings()), ...patch });
  await q("INSERT INTO settings (key, value) VALUES ('app', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [JSON.stringify(next)]);
  return next;
}

export const defaultSystemInstruction = () => DEFAULT_SYSTEM_INSTRUCTION;
