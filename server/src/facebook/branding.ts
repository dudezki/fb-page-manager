import { q } from "../db.js";
import { GraphError, graphDelete, graphGet, graphPost, inspectToken } from "./graph.js";
import { PAGE_PICTURE_FIELD } from "./pages.js";

/** How a Page presents itself on Facebook: its picture, cover and details. Read from Facebook each time; nothing of it is stored. */
export interface Branding {
  name: string | null;
  username: string | null;
  about: string;
  description: string;
  website: string;
  cover: string | null;
  /** Null while the Page still has Facebook's grey placeholder. */
  picture: string | null;
}
export type Details = Pick<Branding, "about" | "description" | "website">;
/** Facebook's own limit for `about`. It documents none for the description. */
export const ABOUT_MAX = 100;

export async function readBranding(pageId: string, token: string): Promise<Branding> {
  const p = await graphGet<{ name?: string; username?: string; about?: string; description?: string; website?: string; cover?: { source?: string }; picture?: { data?: { url?: string; is_silhouette?: boolean } } }>(pageId, token, {
    fields: "name,username,about,description,website,cover{source},picture.width(720).height(720){url,is_silhouette}",
  });
  return {
    name: p.name ?? null,
    username: p.username ?? null,
    about: p.about ?? "",
    description: p.description ?? "",
    website: p.website ?? "",
    cover: p.cover?.source ?? null,
    picture: p.picture?.data?.is_silhouette ? null : (p.picture?.data?.url ?? null),
  };
}

/**
 * What Facebook asks of the token for each change. Its reference names business_management for the cover, and nothing beyond
 * reading for the picture (https://developers.facebook.com/docs/graph-api/reference/page/, read on 2026-12-29).
 */
export const BRANDING_PERMISSIONS = { picture: [], cover: ["pages_manage_metadata", "business_management"], details: ["pages_manage_metadata"] } as const satisfies Record<string, readonly string[]>;
export type BrandingPart = keyof typeof BRANDING_PERMISSIONS;
/** Those the token lacks. Empty when Facebook won't say what it has: the change itself then tells. */
export async function missingFor(part: BrandingPart, token: string): Promise<string[]> {
  if (!BRANDING_PERMISSIONS[part].length) return [];
  const has = (await inspectToken(token))?.scopes;
  return has ? BRANDING_PERMISSIONS[part].filter((p) => !has.includes(p)) : [];
}

export const changeDetails = (pageId: string, token: string, to: Partial<Details>) => graphPost(pageId, token, { ...to });

/** What Facebook shows after a change that differs from what was asked for: it may tidy or drop a value. Null when it can't be read. */
export async function notTaken(pageId: string, token: string, to: Partial<Details>): Promise<(keyof Details)[] | null> {
  const plain = (s: string) => s.trim().replace(/\r\n/g, "\n");
  const now = await readBranding(pageId, token).catch(() => null);
  return now && (Object.keys(to) as (keyof Details)[]).filter((k) => plain(now[k]) !== plain(to[k]!));
}

/** `url`: where Facebook fetches the picture. It takes an address here, not a file. */
export async function changePicture(pageId: string, token: string, url: string) {
  await graphPost(`${pageId}/picture`, token, { picture: url, suppress_stories: true });
  // The app's own copy of the link. The next sync gets it too, so a failure here means nothing.
  await graphGet<{ picture?: { data?: { url?: string } } }>(pageId, token, { fields: PAGE_PICTURE_FIELD })
    .then(async (r) => {
      const now = r.picture?.data?.url;
      if (now) await q("UPDATE pages SET picture_url = $2 WHERE id = $1", [pageId, now]);
    })
    .catch((e: unknown) => console.warn("[branding] picture link not refreshed:", e instanceof Error ? e.message : e));
}

/** A cover is a photo of the Page: it goes up without being published, then becomes the cover. */
export async function changeCover(pageId: string, token: string, image: Buffer, mime: string) {
  const form = new FormData();
  form.set("source", new Blob([new Uint8Array(image)], { type: mime }), `cover.${mime.split("/")[1]}`);
  form.set("published", "false");
  const photo = await graphPost<{ id: string }>(`${pageId}/photos`, token, form, 120_000);
  try {
    await graphPost(pageId, token, { cover: photo.id, no_feed_story: true });
  } catch (e) {
    // Refused for certain: the photo nobody sees isn't left behind. Facebook's codes 1 and 2 are no clear answer, and
    // deleting the photo then could take away a cover that did change.
    if (e instanceof GraphError && e.httpStatus < 500 && e.code !== 1 && e.code !== 2) await graphDelete(photo.id, token).catch(() => {});
    throw e;
  }
}
