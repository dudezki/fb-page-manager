import { ABOUT_MAX, BRANDING_PERMISSIONS, changeCover, changeDetails, changePicture, missingFor, notTaken, readBranding, type BrandingPart, type Details } from "../facebook/branding.js";
import { GraphError } from "../facebook/graph.js";
import type { Page } from "../facebook/pages.js";
import { signedGet } from "../batches/media.js";
import type { User } from "../auth.js";
import { BANNER, changeBanner, changeChannelSettings, DESCRIPTION_MAX, joinKeywords, KEYWORDS_MAX, readChannelBranding, splitKeywords, type ChannelSettings } from "../youtube/branding.js";
import { throttle } from "../auth.js";
import { imageSize } from "../motion/rules.js";
import type { Action, ActionInput, Change } from "./actions.js";
import type { ToolName } from "./catalog.js";
import type { Connection } from "./connections.js";
import { AiToolError, pageToken } from "./facebook.js";
import { mediaBytes, mediaOf, pictureNow, type Media } from "./media.js";
import { connected } from "./youtube.js";

/**
 * How a Page and its YouTube channel present themselves, for AI apps. Every change is prepared with what is there now
 * beside it, so the person compares old and new before a yes. The old picture is a copy kept only for that.
 */

const PAGE_SETTINGS = "https://www.facebook.com/settings?tab=profile";
const studio = (channelId: string) => `https://studio.youtube.com/channel/${encodeURIComponent(channelId)}/editing`;
const channelLink = (channelId: string) => `https://www.youtube.com/channel/${encodeURIComponent(channelId)}`;
const pageLink = (pageId: string) => `https://www.facebook.com/${pageId}`;
const NEW_TOKEN = "To fix it, the person generates a new Page token with that permission and pastes it in Page Manager: Settings, the Page.";

/** A request for a new picture, with a copy of the one that is there now. Without one, the request says why. */
async function beside(c: Connection, now: string | null, what: string, summary: string, input: { channel_id?: string } = {}): Promise<{ input: Omit<ActionInput, "page_id">; summary: string; before?: Media }> {
  const before = now ? await pictureNow(c, now) : null;
  if (before) return { input, summary, before };
  return { input: { ...input, no_before: now ? `The ${what} it has now couldn't be loaded, so only the new one is shown.` : `There is no ${what} now.` }, summary };
}

// ---- Facebook --------------------------------------------------------------------------------------

export async function pageBranding(page: Page) {
  const b = await readBranding(page.id, await pageToken(page.id));
  return {
    page_id: page.id,
    name: b.name ?? page.name,
    username: b.username,
    about: b.about,
    description: b.description,
    website: b.website,
    picture_url: b.picture,
    cover_url: b.cover,
    only_on_facebook: { what: "Name and username", how: "Apps can't change these. The person switches to the Page on Facebook and opens this link.", url: PAGE_SETTINGS },
  };
}

/** The Page's token, once it is known to be allowed this. */
async function allowed(pageId: string, part: BrandingPart): Promise<string> {
  const token = await pageToken(pageId);
  const missing = await missingFor(part, token);
  if (missing.length) throw new AiToolError(`The Page's Facebook token is missing ${missing.join(" and ")}, which this change needs. ${NEW_TOKEN}`);
  return token;
}

const NAMES: Record<keyof Details, string> = { about: "About", description: "Description", website: "Website" };
export async function prepareDetails(page: Page, given: Partial<Details>) {
  const asked = (Object.keys(NAMES) as (keyof Details)[]).filter((k) => given[k] !== undefined);
  if (!asked.length) throw new AiToolError("Say what to change: about, description or website.");
  if ((given.about?.length ?? 0) > ABOUT_MAX) throw new AiToolError(`Facebook takes up to ${ABOUT_MAX} characters in about.`);
  const now = await readBranding(page.id, await allowed(page.id, "details"));
  const changed = asked.filter((k) => given[k] !== now[k]);
  if (!changed.length) throw new AiToolError("The Page already has exactly this. There is nothing to change.");
  return {
    input: { to: Object.fromEntries(changed.map((k) => [k, given[k]!])), changes: changed.map((k): Change => ({ label: NAMES[k], before: now[k], after: given[k]! })) },
    summary: `Change the ${changed.map((k) => NAMES[k].toLowerCase()).join(", ")} of ${page.name}`,
  };
}

export async function preparePagePicture(c: Connection, page: Page, part: "picture" | "cover") {
  const now = await readBranding(page.id, await allowed(page.id, part));
  return beside(c, now[part], part, `Change the ${part} of ${page.name}`);
}

/** Names what is missing when Facebook itself says no, for a token whose permissions it wouldn't list before. */
async function onFacebook<T>(part: BrandingPart, change: () => Promise<T>): Promise<T> {
  try {
    return await change();
  } catch (e) {
    if (!(e instanceof GraphError && e.isPermission)) throw e;
    const needs: readonly string[] = BRANDING_PERMISSIONS[part];
    throw new AiToolError(`${e.friendly} ${needs.length ? `This change needs ${needs.join(" and ")}, and` : "It needs"} a token of someone with full control of the Page. ${NEW_TOKEN}`, { cause: e });
  }
}

// ---- YouTube ---------------------------------------------------------------------------------------

const named = (type: "region" | "language", code: string | undefined) => {
  if (!code) return "";
  try {
    const name = new Intl.DisplayNames("en", { type, fallback: "none" }).of(code);
    return name ? `${name} (${code})` : code;
  } catch {
    return code;
  }
};

export async function channelSettings(pageId: string, user: User) {
  await connected(pageId);
  await throttle(`youtube-videos:${user.id}`, 300, 60);
  const c = await readChannelBranding(pageId);
  return {
    channel_id: c.id,
    name: c.title,
    handle: c.handle,
    description: c.settings.description ?? "",
    keywords: splitKeywords(c.settings.keywords ?? ""),
    country: c.settings.country ?? null,
    language: c.settings.defaultLanguage ?? null,
    banner_url: c.banner,
    avatar_url: c.picture,
    only_on_youtube: { what: "Name, handle and picture", how: "Apps can't change these. The person opens this link.", url: studio(c.id) },
  };
}

export interface ChannelPatch {
  description?: string;
  keywords?: string[];
  country?: string | null;
  language?: string;
}
export async function prepareChannel(page: Page, given: ChannelPatch) {
  if (Object.values(given).every((x) => x === undefined)) throw new AiToolError("Say what to change: description, keywords, country or language.");
  const keywords = given.keywords && joinKeywords(given.keywords);
  if ((given.description?.length ?? 0) > DESCRIPTION_MAX) throw new AiToolError(`YouTube takes up to ${DESCRIPTION_MAX} characters in the description.`);
  if ((keywords?.length ?? 0) > KEYWORDS_MAX) throw new AiToolError(`YouTube takes up to ${KEYWORDS_MAX} characters of keywords in all. These are ${keywords!.length}.`);
  if (given.country && (given.country === "ZZ" || named("region", given.country) === given.country)) throw new AiToolError("The country must be a two-letter code, such as PH or US.");
  await connected(page.id);
  const { id, settings: now } = await readChannelBranding(page.id, true);
  const to: ChannelSettings = {};
  const changes: Change[] = [];
  const list = (line = "") => splitKeywords(line).join(", ");
  if (given.description !== undefined && given.description !== (now.description ?? "")) {
    to.description = given.description;
    changes.push({ label: "Description", before: now.description ?? "", after: given.description });
  }
  if (keywords !== undefined && list(keywords) !== list(now.keywords)) {
    to.keywords = keywords;
    changes.push({ label: "Keywords", before: list(now.keywords), after: list(keywords) });
  }
  if (given.country !== undefined && (given.country ?? "") !== (now.country ?? "")) {
    to.country = given.country ?? "";
    changes.push({ label: "Country", before: named("region", now.country), after: named("region", to.country) });
  }
  if (given.language !== undefined && given.language !== now.defaultLanguage) {
    to.defaultLanguage = given.language;
    changes.push({ label: "Language", before: named("language", now.defaultLanguage), after: named("language", given.language) });
  }
  if (!changes.length) throw new AiToolError("The channel already has exactly this. There is nothing to change.");
  // YouTube fills a language that was never set with English at any change, so the person is told.
  if (!now.defaultLanguage && !to.defaultLanguage) {
    to.defaultLanguage = "en";
    changes.push({ label: "Language", before: "", after: `${named("language", "en")}. YouTube sets it with any change, unless another one is given` });
  }
  return { input: { channel_id: id, to, changes }, summary: `Change the YouTube channel of ${page.name}: ${changes.map((c) => c.label.toLowerCase()).join(", ")}` };
}

export async function prepareBanner(c: Connection, page: Page) {
  await connected(page.id);
  const now = await readChannelBranding(page.id, true);
  return beside(c, now.banner, "banner", `Change the banner of the YouTube channel of ${page.name}`, { channel_id: now.id });
}
export async function checkBanner(file: Media) {
  if (file.bytes > BANNER.bytes) throw new AiToolError("YouTube takes banners up to 6 MB. Use a smaller JPEG or PNG.");
  const size = imageSize(await mediaBytes(file));
  if (!size) throw new AiToolError("Couldn't read that picture's size. Save it again as JPEG or PNG.");
  if (size.width < BANNER.width || size.height < BANNER.height || Math.abs(size.width / size.height - 16 / 9) > 0.01)
    throw new AiToolError(`A YouTube banner has to be 16:9 and at least ${BANNER.width} x ${BANNER.height} pixels. This picture is ${size.width} x ${size.height}. 2560 x 1440 is best.`);
}

// ---- Carrying out what was approved ----------------------------------------------------------------

type Work = (a: Action, user: User) => Promise<Record<string, unknown>>;
/** The new picture comes first in `media`; the old one is only for looking at. */
async function newPicture(a: Action, user: User): Promise<Media> {
  const [file] = await mediaOf(user.workspaceId, (a.input.media ?? []).slice(0, 1));
  if (!file) throw new AiToolError("There is no image to use.");
  return file;
}
const LINK_SECONDS = 900;

export const BRANDING_WORK: Partial<Record<ToolName, Work>> = {
  update_page_picture: async (a, user) => {
    const file = await newPicture(a, user);
    const token = await pageToken(a.input.page_id);
    await onFacebook("picture", async () => changePicture(a.input.page_id, token, await signedGet(file.path, LINK_SECONDS)));
    return { status: "updated", permalink: pageLink(a.input.page_id) };
  },
  update_page_cover: async (a, user) => {
    const file = await newPicture(a, user);
    const token = await pageToken(a.input.page_id);
    const bytes = await mediaBytes(file);
    await onFacebook("cover", () => changeCover(a.input.page_id, token, bytes, file.mime));
    return { status: "updated", permalink: pageLink(a.input.page_id) };
  },
  update_page_details: async (a) => {
    const to = a.input.to as Partial<Details>;
    const token = await pageToken(a.input.page_id);
    await onFacebook("details", () => changeDetails(a.input.page_id, token, to));
    const other = await notTaken(a.input.page_id, token, to);
    return { status: "updated", permalink: pageLink(a.input.page_id), ...(other?.length ? { note: `Facebook accepted this but shows something else now for: ${other.join(", ")}. Look at the Page.` } : {}) };
  },
  youtube_update_channel: async (a) => {
    const channel = String(a.input.channel_id);
    await changeChannelSettings(a.input.page_id, channel, a.input.to as ChannelSettings);
    return { status: "updated", permalink: channelLink(channel) };
  },
  youtube_set_banner: async (a, user) => {
    const file = await newPicture(a, user);
    const channel = String(a.input.channel_id);
    const { shows } = await changeBanner(a.input.page_id, channel, await mediaBytes(file), file.mime);
    return {
      status: "updated",
      permalink: channelLink(channel),
      ...(shows ? {} : { note: "YouTube accepted the banner but doesn't show it yet. Look at the channel in a few minutes before trying again." }),
    };
  },
};
