import { z } from "zod";
import { takesReferences } from "./referenceModels.js";

/**
 * The artwork picker's model list, kept in Settings (owner-only) instead of in code.
 * Each entry names an AI Gateway model; names, descriptions and prices come from the Gateway's
 * public model list, cached for a day. The original seven models keep their short ids so drafts
 * made before this list existed still match; models added later use their Gateway id as their id.
 */

/** Loaded on first use, so the pure helpers below can be unit-tested without a database. */
const db = () => import("../db.js");
const workspace = async () => (await import("../workspace.js")).currentWorkspace();

export class ModelListError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const HttpError = ModelListError;

const GATEWAY_MODELS = "https://ai-gateway.vercel.sh/v1/models";
const DAY = 24 * 60 * 60 * 1000;

export interface CatalogModel {
  gateway: string;
  name: string;
  owner: string;
  description: string;
  /** "chat" for models that return images through Chat Completions (Gemini), else "images". */
  api: "images" | "chat";
  perImage: number | null;
  perToken: { in: number; out: number } | null;
}

export interface SavedModel {
  id: string;
  gateway: string;
  /** Shown name; empty means "use the Gateway's name". */
  label: string;
  /** Remembered when added, so drawing works even when the catalog can't be read. */
  api: "images" | "chat";
}

export interface ImageModelList {
  models: SavedModel[];
  defaultId: string;
}

/** Model as the picker and Settings show it. */
export interface ImageModelView extends SavedModel {
  name: string;
  owner: string;
  description: string;
  price: string | null;
  /** False when the Gateway no longer lists it (only known while the catalog is readable). */
  available: boolean;
  /** Can be given reference images (a character's set). */
  references: boolean;
}

/**
 * Models taken out of the picker for good: every model now letters the title into the art, and FLUX 3.1
 * can't. Dropped from saved lists on read and not offered under "Add a model". Old drafts keep their name.
 */
const RETIRED = new Set(["bfl/flux-3.1-image"]);

/** The original hand-written list, used until the owner saves their own. */
const SEED: (SavedModel & { description: string })[] = [
  {
    id: "gpt-image-2",
    gateway: "openai/gpt-image-2",
    label: "GPT Image 2",
    api: "images",
    description: "OpenAI. Strong at in-image text; letters the title into the art.",
  },
  {
    id: "nano-banana-2",
    gateway: "google/gemini-3.1-flash-image",
    label: "Nano Banana 2",
    api: "chat",
    description: "Google Gemini 3.1 Flash Image. Fast, letters the title into the art.",
  },
  {
    id: "kling-4",
    gateway: "klingai/kling-image-4.0",
    label: "Kling 4.0",
    api: "images",
    description: "Kling AI. Cinematic detail; letters the title into the art.",
  },
  { id: "muse-2", gateway: "meta/muse-image-2.0", label: "Muse 2.0", api: "images", description: "Meta. Lowest-cost option that letters the title." },
  {
    id: "mai-image-2.7",
    gateway: "microsoft/mai-image-2.7",
    label: "MAI Image 2.7",
    api: "images",
    description: "Microsoft. Detailed, realistic rendering; letters the title into the art.",
  },
  {
    id: "minimax-h3",
    gateway: "minimax/minimax-h3-image",
    label: "MiniMax H3",
    api: "images",
    description: "MiniMax. Low token prices; letters the title into the art.",
  },
];
const SEED_NOTES = new Map(SEED.map((s) => [s.gateway, s.description]));

const GatewayId = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/i, "Not an AI Gateway model id")
  .max(100);

const SavedModelSchema = z.object({
  id: z.string().trim().min(1).max(100),
  gateway: GatewayId,
  label: z.string().trim().max(60),
  api: z.enum(["images", "chat"]),
});

export const ImageModelListSchema = z
  .object({ models: z.array(SavedModelSchema).min(1, "Keep at least one model in the picker.").max(40), defaultId: z.string().min(1) })
  .refine((l) => new Set(l.models.map((m) => m.id)).size === l.models.length, "A model is listed twice.")
  .refine((l) => new Set(l.models.map((m) => m.gateway)).size === l.models.length, "A model is listed twice.")
  .refine((l) => l.models.some((m) => m.id === l.defaultId), "The default model must be in the list.");

// ---- Gateway catalog --------------------------------------------------------------------------

let cache: { at: number; models: Map<string, CatalogModel> } | null = null;
let inflight: Promise<Map<string, CatalogModel> | null> | null = null;

const usd = (v: unknown) => {
  const n = typeof v === "string" || typeof v === "number" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** First sentence of a Gateway description, kept short for a list row. */
function shortDescription(text: string): string {
  const first =
    text
      .replace(/\s+/g, " ")
      .trim()
      .split(/(?<=[.!?])\s/)[0] ?? "";
  return first.length > 150 ? `${first.slice(0, 147).trimEnd()}…` : first;
}

function toCatalog(m: Record<string, unknown>): CatalogModel | null {
  const id = typeof m.id === "string" ? m.id : "";
  const type = m.type;
  const tags = Array.isArray(m.tags) ? (m.tags as unknown[]) : [];
  const drawsImages = type === "image" || (type === "language" && tags.includes("image-generation"));
  if (!id.includes("/") || !drawsImages) return null;
  const p = (m.pricing ?? {}) as Record<string, unknown>;
  const perImage = usd(p.image);
  const tIn = usd(p.input);
  const tOut = usd(p.output);
  return {
    gateway: id,
    name: typeof m.name === "string" && m.name ? m.name : id,
    owner: typeof m.owned_by === "string" ? m.owned_by : id.split("/")[0]!,
    description: shortDescription(typeof m.description === "string" ? m.description : ""),
    api: type === "language" ? "chat" : "images",
    perImage,
    perToken: perImage == null && tIn != null && tOut != null ? { in: tIn, out: tOut } : null,
  };
}

/** The Gateway's image models, or null when the list can't be read right now. Needs no credentials. */
export async function imageCatalog(): Promise<Map<string, CatalogModel> | null> {
  if (cache && Date.now() - cache.at < DAY) return cache.models;
  inflight ??= (async () => {
    try {
      const res = await fetch(GATEWAY_MODELS, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return cache?.models ?? null;
      const data = (await res.json()) as { data?: Record<string, unknown>[] };
      const models = new Map<string, CatalogModel>();
      for (const raw of data.data ?? []) {
        const m = toCatalog(raw);
        if (m) models.set(m.gateway, m);
      }
      if (!models.size) return cache?.models ?? null;
      cache = { at: Date.now(), models };
      return models;
    } catch {
      return cache?.models ?? null; // keep yesterday's list rather than none
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** "1.5¢ per image", "$5 in · $30 out / 1M tokens", or null when unknown. */
export function priceLabel(c: Pick<CatalogModel, "perImage" | "perToken"> | undefined): string | null {
  if (!c) return null;
  if (c.perImage != null) {
    const cents = c.perImage * 100;
    return cents < 100 ? `${Number(cents.toFixed(2))}¢ per image` : `$${c.perImage.toFixed(2)} per image`;
  }
  if (c.perToken) {
    const m = (v: number) => {
      const d = Number((v * 1e6).toFixed(2));
      return `$${Number.isInteger(d) ? d : d.toFixed(2)}`;
    };
    return `${m(c.perToken.in)} in · ${m(c.perToken.out)} out / 1M tokens`;
  }
  return null;
}

// ---- Saved list -------------------------------------------------------------------------------

const seedList = (): ImageModelList => ({ models: SEED.map(({ description: _d, ...m }) => m), defaultId: SEED[0]!.id });

/** Drops retired models from a saved list; the default moves to the first model left. */
function withoutRetired(list: ImageModelList): ImageModelList {
  const models = list.models.filter((m) => !RETIRED.has(m.gateway));
  if (models.length === list.models.length) return list;
  if (!models.length) return seedList();
  return { models, defaultId: models.some((m) => m.id === list.defaultId) ? list.defaultId : models[0]!.id };
}

export async function getImageModelList(): Promise<ImageModelList> {
  const row = await (await db()).one<{ value: unknown }>("SELECT value FROM settings WHERE workspace_id = $1 AND key = 'image_models'", [await workspace()]);
  // Saved lists may still carry the old per-model "letters" switch; the schema drops it.
  const parsed = ImageModelListSchema.safeParse(row?.value);
  return parsed.success ? withoutRetired(parsed.data) : seedList();
}

/** "Nano Banana Pro (Gemini 3 Pro Image)" → "Nano Banana Pro": short enough for a button. */
const shortName = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, "") || name;

function view(m: SavedModel, catalog: Map<string, CatalogModel> | null): ImageModelView {
  const c = catalog?.get(m.gateway);
  return {
    ...m,
    name: c ? shortName(c.name) : m.label || m.gateway,
    owner: c?.owner ?? m.gateway.split("/")[0]!,
    description: SEED_NOTES.get(m.gateway) ?? c?.description ?? "",
    price: priceLabel(c),
    available: catalog ? !!c : true,
    references: takesReferences(m.gateway, m.api),
  };
}

/** Saved list with names and prices, for Settings. */
export async function imageModelsForSettings() {
  const [list, catalog] = await Promise.all([getImageModelList(), imageCatalog()]);
  return { models: list.models.map((m) => view(m, catalog)), defaultId: list.defaultId, catalogReadable: !!catalog };
}

/** What the artwork picker offers: saved models the Gateway still lists, in order. */
export async function imageModelsForPicker() {
  const [list, catalog] = await Promise.all([getImageModelList(), imageCatalog()]);
  const models = list.models.map((m) => view(m, catalog)).filter((m) => m.available);
  const defaultId = models.some((m) => m.id === list.defaultId) ? list.defaultId : (models[0]?.id ?? list.defaultId);
  return { models, defaultId };
}

/** Every Gateway image model, for "Add a model". */
export async function imageModelCatalog() {
  const catalog = await imageCatalog();
  if (!catalog) throw new HttpError(503, "Couldn't read AI Gateway's model list right now. Try again in a minute.");
  return [...catalog.values()]
    .filter((c) => !RETIRED.has(c.gateway))
    .sort((a, b) => a.gateway.localeCompare(b.gateway))
    .map((c) => ({ gateway: c.gateway, name: c.name, owner: c.owner, description: c.description, api: c.api, price: priceLabel(c) }));
}

/**
 * Saves the owner's list. New models must be on the Gateway's list now; models already saved may stay
 * even while the catalog can't be read, so a Gateway hiccup never blocks reordering or removing.
 */
export async function saveImageModelList(input: ImageModelList): Promise<ImageModelList> {
  const next = structuredClone(input);
  const [current, catalog] = await Promise.all([getImageModelList(), imageCatalog()]);
  const known = new Map(current.models.map((m) => [m.gateway, m]));
  for (const m of next.models) {
    if (RETIRED.has(m.gateway)) throw new HttpError(400, `${m.label || m.gateway} can't letter titles and is no longer offered.`);
    const c = catalog?.get(m.gateway);
    if (!c && !known.has(m.gateway)) {
      throw new HttpError(
        400,
        catalog ? `${m.gateway} isn't an image model on AI Gateway.` : "Couldn't check new models with AI Gateway right now. Try again in a minute.",
      );
    }
    if (c)
      m.api = c.api; // trust the Gateway, not the browser, on how to call it
    else m.api = known.get(m.gateway)!.api;
    if (known.has(m.gateway))
      m.id = known.get(m.gateway)!.id; // ids never change once drafts may point at them
    else if (SEED.some((s) => s.gateway === m.gateway)) m.id = SEED.find((s) => s.gateway === m.gateway)!.id;
    else m.id = m.gateway;
  }
  if (!next.models.some((m) => m.id === next.defaultId)) {
    // defaultId may have named the gateway id of a model whose id was normalised above
    const byGateway = next.models.find((m) => m.gateway === next.defaultId);
    next.defaultId = byGateway?.id ?? next.models[0]!.id;
  }
  const value = ImageModelListSchema.parse(next);
  await store(value);
  return value;
}

const store = async (list: ImageModelList) =>
  (await db()).q("INSERT INTO settings (workspace_id, key, value) VALUES ($1, 'image_models', $2) ON CONFLICT (workspace_id, key) DO UPDATE SET value = excluded.value", [
    await workspace(),
    JSON.stringify(list),
  ]);

/** Makes one saved model the default, from the picker's "Use as default". */
export async function setDefaultImageModel(id: string): Promise<void> {
  const list = await getImageModelList();
  if (!list.models.some((m) => m.id === id)) throw new HttpError(400, "That image model isn't in the picker any more.");
  await store({ ...list, defaultId: id });
}

/** Resolves a picker id for drawing. Unknown or removed models are refused. */
export async function resolveImageModel(id: string): Promise<{ saved: SavedModel; label: string; price: Pick<CatalogModel, "perImage" | "perToken"> | null }> {
  const [list, catalog] = await Promise.all([getImageModelList(), imageCatalog()]);
  const saved = list.models.find((m) => m.id === id);
  if (!saved) throw new HttpError(400, "That image model isn't in the picker any more. Pick another one.");
  const c = catalog?.get(saved.gateway);
  if (catalog && !c) throw new HttpError(400, `${saved.label || saved.gateway} is no longer on AI Gateway. Pick another model.`);
  return { saved, label: saved.label || (c ? shortName(c.name) : saved.gateway), price: c ? { perImage: c.perImage, perToken: c.perToken } : null };
}

/** For tests. */
export const __test = { shortName, toCatalog, priceLabel, shortDescription, seedList, withoutRetired, resetCache: () => (cache = null) };
