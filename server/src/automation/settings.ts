import { z } from "zod";
import type { CustomerSigns } from "./graph.js";

/** A Page's own limits (Figma 52, A4). They apply whatever the workflow says and take effect when saved. */
export const AutomationSettings = z.object({
  /** Replies in one day on the whole Page; then the assistant pauses itself. */
  repliesPerPage: z.number().int().min(1).max(5000),
  /** After a person replies, the assistant stays quiet until the chat was idle this long. 0: until it is given back. */
  quietHours: z.union([z.literal(0), z.literal(12), z.literal(24), z.literal(72)]),
  /** Said before the first automatic reply in a chat. Empty: it answers straight away. */
  openingLine: z.string().trim().max(300),
});
export type AutomationSettings = z.infer<typeof AutomationSettings>;

export const defaultSettings = (): AutomationSettings => ({ repliesPerPage: 300, quietHours: 24, openingLine: "" });

/** Stored settings over the defaults; anything unreadable falls back to the defaults. */
export function readSettings(stored: unknown): AutomationSettings {
  const r = AutomationSettings.partial().safeParse(stored ?? {});
  return { ...defaultSettings(), ...(r.success ? r.data : {}) };
}

/** What a Page's switches for "Seen" and "typing…" said before these became an Agent's capabilities. Both were on by default. */
export function readSigns(stored: unknown): Required<CustomerSigns> {
  const s = (stored ?? {}) as { markSeen?: unknown; showTyping?: unknown };
  return { seen: s.markSeen !== false, typing: s.showTyping !== false };
}

/** The longest automatic reply. */
export const MAX_REPLY_CHARS = 600;
/** How long to wait for the customer to finish writing, so one reply answers a burst of messages. */
export const SETTLE_MS = 8000;
/** The most rounds of capabilities the agent may use for one reply. */
export const MAX_TOOL_STEPS = 4;
