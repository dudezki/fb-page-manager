/**
 * Photos, videos, voice notes, stickers and files sent in Messenger or added to comments. Pure: no database or
 * network. Facebook's URLs are signed CDN links that expire after a while; a sync stores fresh ones.
 */
export type AttachmentKind = "image" | "video" | "audio" | "file" | "sticker";

export interface Attachment {
  kind: AttachmentKind;
  url: string;
  /** A still for videos, or a smaller image. */
  previewUrl?: string;
  name?: string;
  width?: number;
  height?: number;
}

const MAX = 10;
const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown) => (Array.isArray(v) ? v : []);
/** Only https links are kept: they end up in <img src> and <a href>. */
const url = (v: unknown) => (typeof v === "string" && /^https:\/\/[^\s"<>]+$/i.test(v) && v.length <= 2000 ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined);
const name = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : undefined);

function clean(a: Partial<Attachment> & { kind: AttachmentKind }): Attachment | null {
  if (!a.url) return null;
  const out: Attachment = { kind: a.kind, url: a.url };
  if (a.previewUrl) out.previewUrl = a.previewUrl;
  if (a.name) out.name = a.name;
  if (a.width) out.width = a.width;
  if (a.height) out.height = a.height;
  return out;
}

const kindOf = (mime: string): AttachmentKind =>
  mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file";

/** From a Graph conversation message: `attachments{mime_type,name,image_data,video_data,file_url}` and `sticker`. */
export function fromGraphMessage(m: { attachments?: unknown; sticker?: unknown }): Attachment[] {
  const out: Attachment[] = [];
  const sticker = url(m.sticker);
  if (sticker) out.push({ kind: "sticker", url: sticker });
  for (const raw of arr(obj(m.attachments)?.data)) {
    const a = obj(raw);
    if (!a) continue;
    const image = obj(a.image_data);
    const video = obj(a.video_data);
    const mime = typeof a.mime_type === "string" ? a.mime_type : "";
    const att = image
      ? clean({ kind: image.render_as_sticker ? "sticker" : "image", url: url(image.url), previewUrl: url(image.preview_url), width: num(image.width), height: num(image.height), name: name(a.name) })
      : video
        ? clean({ kind: "video", url: url(video.url), previewUrl: url(video.preview_url), width: num(video.width), height: num(video.height), name: name(a.name) })
        : clean({ kind: kindOf(mime), url: url(a.file_url), name: name(a.name) });
    if (att) out.push(att);
  }
  return out.slice(0, MAX);
}

/** From a Graph comment's `attachment{type,url,media{image{src,width,height}}}`. */
export function fromGraphComment(c: { attachment?: unknown }): Attachment[] {
  const a = obj(c.attachment);
  if (!a) return [];
  const image = obj(obj(a.media)?.image);
  const type = typeof a.type === "string" ? a.type : "";
  const kind: AttachmentKind = type === "sticker" ? "sticker" : type.startsWith("video") || type === "animated_image_video" ? "video" : image ? "image" : "file";
  const att =
    kind === "video"
      ? clean({ kind, url: url(a.url) ?? url(image?.src), previewUrl: url(image?.src), width: num(image?.width), height: num(image?.height) })
      : clean({ kind, url: url(image?.src) ?? url(a.url), width: num(image?.width), height: num(image?.height) });
  return att ? [att] : [];
}

/** From a Messenger webhook message: `attachments: [{ type, payload: { url, sticker_id } }]`. */
export function fromWebhookMessage(message: Record<string, unknown>): Attachment[] {
  const out: Attachment[] = [];
  for (const raw of arr(message.attachments)) {
    const a = obj(raw);
    const p = obj(a?.payload);
    const type = typeof a?.type === "string" ? a.type : "";
    if (!a || !p || !["image", "video", "audio", "file"].includes(type)) continue; // skips locations, templates, links
    const att = clean({ kind: p.sticker_id ? "sticker" : (type as AttachmentKind), url: url(p.url) });
    if (att) out.push(att);
  }
  return out.slice(0, MAX);
}

/** From a comment in a feed webhook, which has a bare link: `photo` or `video`. The next sync brings its size and a still. */
export function fromWebhookComment(v: Record<string, unknown>): Attachment[] {
  const att = clean({ kind: "video", url: url(v.video) }) ?? clean({ kind: "image", url: url(v.photo) });
  return att ? [att] : [];
}

/** What a message without words shows as in the list and to the AI. */
export function attachmentText(list: Attachment[]): string {
  const k = list[0]?.kind;
  if (!k) return "Sent an attachment";
  const many = list.length > 1;
  return k === "image"
    ? many ? `Sent ${list.length} photos` : "Sent a photo"
    : k === "video" ? "Sent a video" : k === "audio" ? "Sent a voice message" : k === "sticker" ? "Sent a sticker" : many ? `Sent ${list.length} files` : "Sent a file";
}
