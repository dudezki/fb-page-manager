import { z } from "zod";
import { config } from "../config.js";
import { safeFetch } from "./safeFetch.js";

/**
 * Which AI apps may ask to be connected. An app names itself with an https address that serves a small public document
 * about it (OAuth Client ID Metadata Document): its name and where sign-in may return to. Only hosts listed here are
 * believed, so nobody else can put up a consent page in this app's name. Add a host with AI_CLIENT_HOSTS.
 */

export interface AiClient {
  id: string;
  name: string;
  host: string;
  redirectUris: string[];
}

const Document = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(80),
  redirect_uris: z.array(z.string().max(500)).min(1).max(20),
});

const CACHE_MS = 60 * 60_000;
const cache = new Map<string, { at: number; client: AiClient }>();
type Load = (url: string) => Promise<Buffer>;
const load: Load = (url) => safeFetch(url, { maxBytes: 64 * 1024, timeoutMs: 10_000 });

/** Null when the app isn't one of the known ones, or its document doesn't hold up. */
export async function aiClient(id: string, fetchDocument: Load = load): Promise<AiClient | null> {
  let url: URL;
  try {
    url = new URL(id);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.href !== id || url.pathname === "/" || url.search || url.hash || url.port || url.username || !config.aiClientHosts.includes(url.hostname)) return null;
  const known = cache.get(id);
  if (known && Date.now() - known.at < CACHE_MS) return known.client;
  let doc: z.infer<typeof Document>;
  try {
    doc = Document.parse(JSON.parse((await fetchDocument(id)).toString("utf8")));
  } catch {
    return null;
  }
  if (doc.client_id !== id) return null;
  const redirectUris = doc.redirect_uris.filter((u) => URL.canParse(u) && new URL(u).protocol === "https:");
  if (!redirectUris.length) return null;
  const client = { id, name: doc.client_name, host: url.hostname, redirectUris };
  if (cache.size > 50) cache.clear();
  cache.set(id, { at: Date.now(), client });
  return client;
}
