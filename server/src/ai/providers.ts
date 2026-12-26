import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { config } from "../config.js";
import { getSettings } from "../settings.js";
import { replyCost } from "../spend/cost.js";
import { assertBudget, recordSpend } from "../spend/spend.js";
import { gatewayToken as signIn } from "./gatewayKey.js";
import { textModels, type LeastThinking } from "./textModels.js";
import { OLLAMA_CLOUD, workspaceKey, type AiProviderId } from "./workspaceKeys.js";
import { mayUsePlatformKeys } from "../workspace.js";

export class AiError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

export interface SentImage {
  bytes: Buffer;
  mime: "image/jpeg" | "image/png" | "image/webp";
}

export interface JsonRequest<T extends z.ZodType> {
  system: string;
  prompt: string;
  /** A photo to look at with the prompt. Check seesImages first. */
  image?: SentImage;
  schema: T;
  effort?: "low" | "medium" | "high";
  /** Short copy that needs no working out: asks a Gateway model not to think first, where its maker allows that. Some think for minutes otherwise. */
  quick?: boolean;
  /** Aborts the model call, e.g. when the person presses Stop. */
  signal?: AbortSignal;
  /** Told what each model call cost in USD, or null when the provider doesn't say. */
  onCost?: (usd: number | null) => void;
  /** Told which ledger entry each model call became, so its answer can be rated. The last one is the answer returned. */
  onRequest?: (r: RequestRef | null) => void;
}

/** One request on the AI spend ledger. */
export interface RequestRef {
  id: string;
  model: string;
}

/** A timeout that also ends early when `signal` aborts. */
export const timeoutOr = (ms: number, signal?: AbortSignal) => (signal ? AbortSignal.any([AbortSignal.timeout(ms), signal]) : AbortSignal.timeout(ms));

export interface AiProvider {
  id: AiProviderId;
  label: string;
  /** Whether the model can look at photos; null when that can't be found out. */
  seesImages(): Promise<boolean | null>;
  generateJson<T extends z.ZodType>(req: JsonRequest<T>): Promise<z.infer<T>>;
}

let anthropicClient: Anthropic | null = null;

const noKey = (provider: string) => new AiError(`This workspace has no ${provider} key. The super admin can add one in Settings.`, 503);

/** Claude with the workspace's own key, else with the app's, which only the first workspace may use. */
async function claude(): Promise<{ client: Anthropic; own: boolean }> {
  const key = await workspaceKey("anthropic");
  if (key) return { client: new Anthropic({ apiKey: key }), own: true };
  if (!mayUsePlatformKeys()) throw noKey("Claude");
  anthropicClient ??= new Anthropic(config.ai.anthropicApiKey ? { apiKey: config.ai.anthropicApiKey } : {});
  return { client: anthropicClient, own: false };
}

interface OllamaMessage {
  role: string;
  content: string;
  /** Base64, without a data: prefix. */
  images?: string[];
}
interface OllamaServer {
  url: string;
  key: string | undefined;
  own: boolean;
}

/** Ollama Cloud with the workspace's own key, else the app's server, which only the first workspace may use. Null: neither. */
async function ollamaServer(): Promise<OllamaServer | null> {
  const key = await workspaceKey("ollama");
  if (key) return { url: OLLAMA_CLOUD, key, own: true };
  return mayUsePlatformKeys() ? { url: config.ai.ollamaUrl, key: config.ai.ollamaApiKey, own: false } : null;
}

/** What the ledger calls this work, and the Page it is for. */
interface Job {
  what: string;
  pageId: string | null;
}

const anthropicProvider = (model: string, job: Job): AiProvider => ({
  id: "anthropic",
  label: `Claude, Anthropic API (${model})`,
  seesImages: async () => true,
  async generateJson(req) {
    const { client, own } = await claude();
    await assertBudget();
    // Server-side refusal fallbacks exist for Opus/Sonnet/Fable, not Haiku, so only ask for them there.
    const fallback = /haiku/.test(model) ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };
    try {
      const response = await client.beta.messages.parse({
        model,
        max_tokens: 8000,
        ...fallback,
        output_config: { effort: req.effort ?? "medium", format: zodOutputFormat(req.schema) },
        system: req.system,
        messages: [
          {
            role: "user",
            content: req.image ? [{ type: "image", source: { type: "base64", media_type: req.image.mime, data: req.image.bytes.toString("base64") } }, { type: "text", text: req.prompt }] : req.prompt,
          },
        ],
      }, { signal: req.signal });
      // Anthropic reports tokens, not a price, so these are listed as requests without a cost.
      const id = await recordSpend({ feature: "text", ...job, model, tokensIn: response.usage.input_tokens, tokensOut: response.usage.output_tokens, costUsd: null });
      req.onCost?.(null);
      req.onRequest?.(id ? { id, model } : null);
      if (response.stop_reason === "refusal") {
        throw new AiError("Claude declined this request. Try rewording the description.", 422);
      }
      if (response.stop_reason === "max_tokens") throw new AiError("Claude's answer was cut off. Try again.");
      if (response.parsed_output == null) throw new AiError("Claude returned an answer in an unexpected format. Try again.");
      return response.parsed_output as z.infer<typeof req.schema>;
    } catch (error) {
      if (error instanceof AiError) throw error;
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
        throw new AiError(own ? "Anthropic refused this workspace's key. The super admin can replace it in Settings." : "Anthropic rejected the credentials. Check ANTHROPIC_GENERAL_API_KEY.", 401);
      }
      if (error instanceof Anthropic.RateLimitError) throw new AiError("Anthropic rate limit reached. Wait a minute and try again.", 429);
      if (error instanceof Anthropic.BadRequestError) throw new AiError(`Anthropic rejected the request: ${error.message}`, 400);
      if (error instanceof Anthropic.APIConnectionError) throw new AiError("Could not reach the Anthropic API. Check your internet connection.");
      if (error instanceof Anthropic.APIError) throw new AiError(`Anthropic API error ${error.status ?? ""}: ${error.message}`);
      const message = error instanceof Error ? error.message : String(error);
      if (/credential|api key|apiKey|auth/i.test(message)) {
        throw new AiError("No Anthropic key found. Set ANTHROPIC_GENERAL_API_KEY (or ANTHROPIC_API_KEY).", 401);
      }
      throw new AiError(`Claude request failed: ${message}`);
    }
  },
});

const ollamaProvider = (model: string): AiProvider => ({
  id: "ollama",
  label: `Ollama (${model || "no model set"})`,
  async seesImages() {
    const server = await ollamaServer();
    if (!server || !model) return null;
    try {
      const res = await fetch(`${server.url}/api/show`, { method: "POST", headers: ollamaHeaders(server), body: JSON.stringify({ model }), signal: AbortSignal.timeout(5000) });
      const { capabilities } = (await res.json()) as { capabilities?: string[] };
      return res.ok && Array.isArray(capabilities) ? capabilities.includes("vision") : null;
    } catch {
      return null;
    }
  },
  async generateJson(req) {
    const server = await ollamaServer();
    if (!server) throw noKey("Ollama Cloud");
    if (!model) throw new AiError("No Ollama model is set. Choose one in Settings.", 400);
    const jsonSchema = z.toJSONSchema(req.schema);
    // Some cloud models ignore `format`, so the schema is also spelled out in the instructions.
    const system = `${req.system}\n\nReply with one JSON object only, no prose and no code fences, matching this JSON Schema:\n${JSON.stringify(jsonSchema)}`;
    const messages: OllamaMessage[] = [
      { role: "system", content: system },
      { role: "user", content: req.prompt, ...(req.image ? { images: [req.image.bytes.toString("base64")] } : {}) },
    ];
    let lastProblem = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      const content = await ollamaChat(server, model, jsonSchema, messages, req.signal);
      const result = parseModelJson(content, req.schema);
      if (result.ok) return result.value as z.infer<typeof req.schema>;
      lastProblem = result.problem;
      console.warn(`Ollama ${model} attempt ${attempt}: ${result.problem}. Output starts: ${content.slice(0, 300).replace(/\s+/g, " ")}`);
      // Second try: show the model its own answer and exactly what was wrong with it.
      messages.push(
        { role: "assistant", content: content.slice(0, 6000) },
        { role: "user", content: `That answer was not valid: ${result.problem}. Reply again with only the corrected JSON object.` },
      );
    }
    throw new AiError(`The Ollama model "${model}" did not return valid JSON (${lastProblem}). Try again, or pick another model in Settings.`);
  },
});

/** A message as the Gateway's OpenAI-style endpoint takes it: text, or text with a photo. */
interface GatewayMessage {
  role: string;
  content: string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];
}
const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";

/** The Gateway accepts the Page's own key, the workspace's, an app-wide key, or the short-lived token every Vercel deployment gets for itself. */
async function gatewayToken(pageId?: string | null): Promise<string> {
  const token = await signIn(pageId);
  if (!token) throw noKey("Vercel AI Gateway");
  return token;
}

/** Text through Vercel AI Gateway's OpenAI-compatible chat endpoint. One adapter reaches every model the Gateway lists. */
const gatewayProvider = (model: string, job: Job): AiProvider => ({
  id: "gateway",
  label: `Vercel AI Gateway (${model || "no model set"})`,
  seesImages: async () => (await textModels())?.sees.get(model) ?? null,
  async generateJson(req) {
    if (!model) throw new AiError("No AI Gateway model is set. Choose one in Settings.", 400);
    await assertBudget();
    const jsonSchema = z.toJSONSchema(req.schema);
    // Not every model behind the Gateway honours response_format, so the schema is also spelled out.
    const system = `${req.system}\n\nReply with one JSON object only, no prose and no code fences, matching this JSON Schema:\n${JSON.stringify(jsonSchema)}`;
    const messages: GatewayMessage[] = [
      { role: "system", content: system },
      {
        role: "user",
        content: req.image ? [{ type: "text", text: req.prompt }, { type: "image_url", image_url: { url: `data:${req.image.mime};base64,${req.image.bytes.toString("base64")}` } }] : req.prompt,
      },
    ];
    let structured = true;
    let least = req.quick ? ((await textModels())?.least.get(model) ?? null) : null;
    let lastProblem = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      let content: string;
      try {
        content = await gatewayChat(model, messages, structured ? jsonSchema : null, req.signal, job, req, least);
      } catch (error) {
        // A model that rejects structured output still gets one plain try; the reply is checked either way.
        if (!(structured && error instanceof AiError && error.status === 400)) throw error;
        structured = false;
        least = null;
        content = await gatewayChat(model, messages, null, req.signal, job, req);
      }
      const result = parseModelJson(content, req.schema);
      if (result.ok) return result.value as z.infer<typeof req.schema>;
      lastProblem = result.problem;
      console.warn(`AI Gateway ${model} attempt ${attempt}: ${result.problem}. Output starts: ${content.slice(0, 300).replace(/\s+/g, " ")}`);
      messages.push(
        { role: "assistant", content: content.slice(0, 6000) },
        { role: "user", content: `That answer was not valid: ${result.problem}. Reply again with only the corrected JSON object.` },
      );
    }
    throw new AiError(`The AI Gateway model "${model}" did not return valid JSON (${lastProblem}). Try again, or pick another model in Settings.`);
  },
});

async function gatewayChat(model: string, messages: GatewayMessage[], jsonSchema: unknown | null, stop: AbortSignal | undefined, job: Job, told: Pick<JsonRequest<z.ZodType>, "onCost" | "onRequest">, least: LeastThinking | null = null): Promise<string> {
  const token = await gatewayToken(job.pageId);
  const sent = Date.now();
  let res: Response;
  try {
    res = await fetch(`${GATEWAY_URL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      signal: timeoutOr(120_000, stop),
      body: JSON.stringify({
        model,
        stream: false,
        messages,
        ...(jsonSchema ? { response_format: { type: "json_schema", json_schema: { name: "result", schema: jsonSchema } } } : {}),
        ...(least ? { reasoning: least } : {}),
      }),
    });
  } catch (error) {
    if (!stop?.aborted && error instanceof Error && error.name === "TimeoutError") throw new AiError(`The model "${model}" took longer than 2 minutes. Try again, or pick a faster one in Settings.`, 504);
    throw new AiError("Could not reach Vercel AI Gateway. Check your internet connection.");
  }
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    if (res.status === 401 || res.status === 403) throw new AiError("Vercel AI Gateway rejected the credentials. Check the AI Gateway key in Settings: the Page's own, else the workspace's.", 401);
    if (res.status === 402) throw new AiError("Vercel AI Gateway needs credit. Add credit in the Vercel dashboard (AI Gateway, Top up), then try again.", 402);
    if (res.status === 404) throw new AiError(`AI Gateway has no model "${model}". Pick one from the list in Settings.`, 400);
    if (res.status === 429) throw new AiError("Vercel AI Gateway rate limit reached. Wait a minute and try again.", 429);
    if (res.status === 400) throw new AiError(`AI Gateway rejected the request: ${body}`, 400);
    throw new AiError(`AI Gateway error ${res.status}: ${body}`);
  }
  const data = (await res.json()) as { id?: string; usage?: { prompt_tokens?: number; completion_tokens?: number }; choices?: { message?: { content?: string | null } }[] };
  const id = await recordSpend({ feature: "text", ...job, model, tokensIn: data.usage?.prompt_tokens, tokensOut: data.usage?.completion_tokens, costUsd: replyCost(data), generationId: data.id, durationMs: Date.now() - sent });
  told.onCost?.(replyCost(data));
  told.onRequest?.(id ? { id, model } : null);
  return data.choices?.[0]?.message?.content ?? "";
}

async function ollamaChat(server: OllamaServer, model: string, format: unknown, messages: OllamaMessage[], stop?: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${server.url}/api/chat`, {
      method: "POST",
      headers: ollamaHeaders(server),
      signal: timeoutOr(120_000, stop),
      body: JSON.stringify({ model, stream: false, format, options: { temperature: 0.4 }, messages }),
    });
  } catch {
    throw new AiError(server.key ? "Could not reach Ollama Cloud." : `Could not reach Ollama at ${server.url}. Start it with \`ollama serve\`.`);
  }
  if (!res.ok) {
    const body = await res.text();
    if (res.status === 401 || res.status === 403) throw new AiError(server.own ? "Ollama Cloud refused this workspace's key. The super admin can replace it in Settings." : "Ollama Cloud rejected OLLAMA_API_KEY.", 401);
    if (res.status === 404) throw new AiError(`Ollama has no model "${model}". Pick one from the list in Settings.`, 400);
    throw new AiError(`Ollama error ${res.status}: ${body.slice(0, 300)}`);
  }
  const data = (await res.json()) as { message?: { content?: string; thinking?: string } };
  return data.message?.content || "";
}

/**
 * Pulls a JSON object out of a model reply and checks it against the schema.
 * Tolerates <think> blocks, code fences, text around the object, a bare array for a single-array schema,
 * and enum values in the wrong case.
 */
export function parseModelJson<T extends z.ZodType>(content: string, schema: T): { ok: true; value: z.infer<T> } | { ok: false; problem: string } {
  let text = content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1]!.trim();
  const first = text.search(/[[{]/);
  const last = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (first < 0 || last <= first) return { ok: false, problem: content.trim() ? "no JSON object found" : "empty reply" };
  let value: unknown;
  try {
    value = JSON.parse(text.slice(first, last + 1));
  } catch {
    return { ok: false, problem: "the JSON could not be parsed" };
  }
  // A bare array where the schema wants { key: [...] } with a single array field.
  if (Array.isArray(value) && schema instanceof z.ZodObject) {
    const keys = Object.keys(schema.shape);
    if (keys.length === 1) value = { [keys[0]!]: value };
  }
  const exact = schema.safeParse(value);
  if (exact.success) return { ok: true, value: exact.data };
  // Only if the reply fails as-is: retry with enum-like words lower-cased ("High" -> "high").
  const parsed = schema.safeParse(lowerEnums(value));
  if (parsed.success) return { ok: true, value: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, problem: issue ? `${issue.path.join(".") || "root"}: ${issue.message}` : "it did not match the expected shape" };
}

/** Lower-cases short single-word strings so "High" matches the enum "high"; longer text is left alone. */
function lowerEnums(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(lowerEnums);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lowerEnums(x)]));
  if (typeof v === "string" && /^[A-Za-z]{2,12}$/.test(v.trim())) return v.trim().toLowerCase();
  return v;
}

function ollamaHeaders(server: OllamaServer): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  if (server.key) h.authorization = `Bearer ${server.key}`;
  return h;
}

/** A Page's own choice of provider and model. A null provider means "use the workspace default". */
export interface ProviderOverride {
  aiProvider: AiProviderId | null;
  aiModel: string;
}

/** The provider for this work. `what` names it on the AI spend page; `pageId` picks the Page's own AI Gateway key when it has one. */
export async function getProvider(what: string, override?: ProviderOverride | null, pageId?: string | null): Promise<AiProvider> {
  const s = await getSettings();
  const id = override?.aiProvider ?? s.aiProvider;
  const own = override?.aiProvider ? override.aiModel.trim() : "";
  const job: Job = { what, pageId: pageId ?? null };
  if (id === "gateway") return gatewayProvider(own || s.gatewayModel, job);
  return id === "ollama" ? ollamaProvider(own || s.ollamaModel) : anthropicProvider(own || s.anthropicModel, job);
}

/** The models Ollama offers this workspace, and where. `models` is null when it can't be reached or the workspace has no key. */
export async function ollamaInfo(): Promise<{ url: string; cloud: boolean; models: string[] | null }> {
  const server = await ollamaServer();
  if (!server) return { url: OLLAMA_CLOUD, cloud: true, models: null };
  const info = { url: server.url, cloud: !!server.key };
  try {
    const res = await fetch(`${server.url}/api/tags`, { headers: ollamaHeaders(server), signal: AbortSignal.timeout(5000) });
    if (!res.ok) return { ...info, models: null };
    const data = (await res.json()) as { models?: { name: string }[] };
    return { ...info, models: (data.models ?? []).map((m) => m.name) };
  } catch {
    return { ...info, models: null };
  }
}
