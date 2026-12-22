import { timeoutOr } from "../ai/providers.js";
import { gatewayToken } from "../ai/gatewayKey.js";
import { assertBudget } from "../spend/spend.js";
import { CHARACTER_REFERENCES, MAX_REFERENCES, takesReferences } from "./referenceModels.js";

export { CHARACTER_REFERENCES, MAX_REFERENCES, takesReferences };

/**
 * Draws artwork through Vercel AI Gateway. Which models are offered lives in Settings (imageModelList.ts);
 * this file only knows how to call a Gateway image model.
 * Token-priced models report usage per call, which is stored with each draft so the real cost is visible.
 */

export interface ModelSpec {
  gateway: string;
  api: "images" | "chat";
  /** USD per image, for models priced per image. */
  perImage?: number | null;
  /** USD per token in / out, for models priced by tokens. */
  perToken?: { in: number; out: number } | null;
}

export class ImageModelError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

/** An image sent with the prompt so the model keeps a character's face, hair and build. */
export interface ReferenceImage {
  bytes: Buffer;
  mime: string;
}

export interface DrawResult {
  image: Buffer;
  mime: string;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
}

const GATEWAY = "https://ai-gateway.vercel.sh/v1";
const TIMEOUT = 180_000;

async function gatewayAuth(pageId?: string | null) {
  const token = await gatewayToken(pageId);
  if (!token) throw new ImageModelError("Image generation isn't available here: AI Gateway needs the Vercel deployment, AI_GATEWAY_API_KEY, or a key in the Page's settings.", 503);
  return token;
}

/** Sniffs JPEG / PNG / WebP so the image is served and uploaded with the right type. */
export function imageMime(b: Buffer): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

function failure(status: number, text: string, label: string): ImageModelError {
  let detail = text.slice(0, 200);
  try {
    detail = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? detail;
  } catch {
    /* keep raw text */
  }
  if (status === 402 || (status === 403 && /credit|free tier/i.test(detail))) {
    return new ImageModelError(`${label} needs AI Gateway credit. Add credit in the Vercel dashboard (AI Gateway → Top up), then try again. Picking a frame stays free.`, 402);
  }
  if (status === 401 || status === 403) return new ImageModelError(`AI Gateway refused the request: ${detail.slice(0, 200)}`);
  if (status === 429) return new ImageModelError("AI Gateway is rate-limiting image requests. Wait a minute and try again.", 429);
  return new ImageModelError(`${label} failed (${status}): ${detail.slice(0, 200)}`);
}

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
}
const usageOf = (u?: Usage) => ({
  tokensIn: u?.input_tokens ?? u?.prompt_tokens ?? null,
  tokensOut: u?.output_tokens ?? u?.completion_tokens ?? null,
});

function cost(spec: ModelSpec, tokensIn: number | null, tokensOut: number | null) {
  if (spec.perImage != null) return spec.perImage;
  if (spec.perToken && tokensIn != null && tokensOut != null) return tokensIn * spec.perToken.in + tokensOut * spec.perToken.out;
  return null;
}

async function fromUrl(url: string, stop?: AbortSignal): Promise<Buffer> {
  if (url.startsWith("data:")) return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  if (!url.startsWith("https://")) throw new ImageModelError("The image model returned an image link that isn't https.");
  const res = await fetch(url, { signal: timeoutOr(60_000, stop) });
  if (!res.ok) throw new ImageModelError("Couldn't download the generated image. Try again.");
  return Buffer.from(await res.arrayBuffer());
}

export const ASPECTS = ["16:9", "9:16", "1:1", "4:5"] as const;
export type Aspect = (typeof ASPECTS)[number];
/** Plain words for the prompt, and the nearest size the common image APIs accept (the app crops to the exact ratio). */
const ASPECT_INFO: Record<Aspect, { words: string; size: string }> = {
  "16:9": { words: "16:9 widescreen landscape", size: "1536x1024" },
  "9:16": { words: "9:16 tall portrait (full phone screen)", size: "1024x1536" },
  "1:1": { words: "1:1 square", size: "1024x1024" },
  "4:5": { words: "4:5 portrait", size: "1024x1536" },
};
export const aspectWords = (a: Aspect) => ASPECT_INFO[a].words;

/** OpenAI-compatible /images/generations. Some models reject `size` or `response_format`, so drop them in turn. */
async function viaImages(spec: ModelSpec, prompt: string, aspect: Aspect, label: string, stop?: AbortSignal, pageId?: string | null) {
  const auth = await gatewayAuth(pageId);
  const size = ASPECT_INFO[aspect].size;
  const bfl = spec.gateway.startsWith("bfl/");
  const attempts: Record<string, unknown>[] = [
    { size, response_format: "b64_json" },
    { response_format: "b64_json" },
    {},
  ];
  let res: Response | undefined;
  let text = "";
  for (const extra of attempts) {
    res = await fetch(`${GATEWAY}/images/generations`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: spec.gateway,
        prompt,
        n: 1,
        ...extra,
        ...(bfl ? { providerOptions: { blackForestLabs: { outputFormat: "jpeg" } } } : {}),
      }),
      signal: timeoutOr(TIMEOUT, stop),
    });
    text = await res.text();
    if (res.status !== 400) break;
  }
  if (!res!.ok) throw failure(res!.status, text, label);
  let json: { data?: { b64_json?: string; url?: string }[]; usage?: Usage };
  try {
    json = JSON.parse(text);
  } catch {
    throw new ImageModelError(`${label} returned an unreadable reply. Try again.`);
  }
  const d = json.data?.[0];
  const image = d?.b64_json ? Buffer.from(d.b64_json, "base64") : d?.url ? await fromUrl(d.url, stop) : null;
  if (!image) throw new ImageModelError(`${label} returned no image. Try again.`);
  return { image, ...usageOf(json.usage) };
}

/** OpenAI-compatible /images/edits: the prompt plus source images, sent as a form. Drops `size` if the model rejects it. */
async function viaEdits(spec: ModelSpec, prompt: string, aspect: Aspect, label: string, refs: ReferenceImage[], stop?: AbortSignal, pageId?: string | null) {
  const auth = await gatewayAuth(pageId);
  let res: Response | undefined;
  let text = "";
  for (const withSize of [true, false]) {
    const form = new FormData();
    form.set("model", spec.gateway);
    form.set("prompt", prompt);
    form.set("n", "1");
    if (withSize) form.set("size", ASPECT_INFO[aspect].size);
    const field = refs.length > 1 ? "image[]" : "image";
    refs.forEach((r, i) => form.append(field, new Blob([new Uint8Array(r.bytes)], { type: r.mime }), `reference-${i + 1}.${r.mime.split("/")[1]}`));
    res = await fetch(`${GATEWAY}/images/edits`, { method: "POST", headers: { authorization: `Bearer ${auth}` }, body: form, signal: timeoutOr(TIMEOUT, stop) });
    text = await res.text();
    if (res.status !== 400) break;
  }
  if (!res!.ok) throw failure(res!.status, text, label);
  let json: { data?: { b64_json?: string; url?: string }[]; usage?: Usage };
  try {
    json = JSON.parse(text);
  } catch {
    throw new ImageModelError(`${label} returned an unreadable reply. Try again.`);
  }
  const d = json.data?.[0];
  const image = d?.b64_json ? Buffer.from(d.b64_json, "base64") : d?.url ? await fromUrl(d.url, stop) : null;
  if (!image) throw new ImageModelError(`${label} returned no image. Try again.`);
  return { image, ...usageOf(json.usage) };
}

/** Chat Completions with image output (Gemini / Nano Banana). The aspect ratio is asked for in the prompt. */
async function viaChat(spec: ModelSpec, prompt: string, aspect: Aspect, label: string, stop?: AbortSignal, refs: ReferenceImage[] = [], pageId?: string | null) {
  const auth = await gatewayAuth(pageId);
  const ask = `${prompt}\n\nOutput one image only, aspect ratio ${ASPECT_INFO[aspect].words}.`;
  const content = refs.length
    ? [{ type: "text", text: ask }, ...refs.map((r) => ({ type: "image_url", image_url: { url: `data:${r.mime};base64,${r.bytes.toString("base64")}` } }))]
    : ask;
  const res = await fetch(`${GATEWAY}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth}`, "content-type": "application/json" },
    body: JSON.stringify({ model: spec.gateway, messages: [{ role: "user", content }], modalities: ["text", "image"], stream: false }),
    signal: timeoutOr(TIMEOUT, stop),
  });
  const text = await res.text();
  if (!res.ok) throw failure(res.status, text, label);
  let json: { choices?: { message?: { images?: { image_url?: { url?: string } }[] } }[]; usage?: Usage };
  try {
    json = JSON.parse(text);
  } catch {
    throw new ImageModelError(`${label} returned an unreadable reply. Try again.`);
  }
  const url = json.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  if (!url) throw new ImageModelError(`${label} replied without an image (it may have declined the prompt). Try again or pick another model.`);
  return { image: await fromUrl(url, stop), ...usageOf(json.usage) };
}

/** Draws one image. `refs` are used only by models that take references; check takesReferences before passing them. */
/** `pageId` signs in with the Page's own AI Gateway key when it has one. */
export async function drawWith(spec: ModelSpec, prompt: string, aspect: Aspect, label: string, stop?: AbortSignal, refs: ReferenceImage[] = [], pageId?: string | null): Promise<DrawResult> {
  await assertBudget();
  const useRefs = refs.length > 0 && takesReferences(spec.gateway, spec.api) ? refs.slice(0, MAX_REFERENCES) : [];
  const r =
    spec.api === "chat"
      ? await viaChat(spec, prompt, aspect, label, stop, useRefs, pageId)
      : useRefs.length
        ? await viaEdits(spec, prompt, aspect, label, useRefs, stop, pageId)
        : await viaImages(spec, prompt, aspect, label, stop, pageId);
  if (r.image.length > 12 * 1024 * 1024) throw new ImageModelError(`${label} returned an image over 12 MB. Try again.`);
  const mime = imageMime(r.image);
  if (!mime) throw new ImageModelError(`${label} returned a file that isn't a JPEG, PNG or WebP image.`);
  return { image: r.image, mime, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: cost(spec, r.tokensIn, r.tokensOut) };
}
