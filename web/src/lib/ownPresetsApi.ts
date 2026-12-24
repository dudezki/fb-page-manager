import { request, type ImagePreset } from "../api";
import type { WardrobeHair, WardrobeOutfit } from "./wardrobeApi";

/** Photo setup entries made from your own photos (Figma 81). Super admin only. */
export type OwnKind = "shot" | "mood" | "outfit" | "hair" | "place";
export type OwnEntry = ImagePreset | WardrobeOutfit | WardrobeHair;
export type PhotoReading = { model: string; costUsd: number | null } & (
  | { result: "ok"; name: string; prompt: string }
  | { result: "other"; shows: OwnKind | null }
  | { result: "refused"; reason: string }
);

const base = "/api/own-presets";
export const ownPresetsApi = {
  /** Paid: the Page's text model looks at the photo. Nothing is saved. */
  read: (kind: OwnKind, jpeg: string, pageId: string | null, signal?: AbortSignal) => request<PhotoReading>("POST", `${base}/read`, { kind, jpeg, pageId }, signal),
  create: (f: { kind: OwnKind; name: string; prompt: string; jpeg: string }) => request<{ entry: OwnEntry }>("POST", base, f),
  update: (kind: OwnKind, id: string, patch: { name?: string; prompt?: string; archived?: boolean }) => request<{ entry: OwnEntry }>("PATCH", `${base}/${kind}/${encodeURIComponent(id)}`, patch),
};
