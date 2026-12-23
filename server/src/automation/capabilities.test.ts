import assert from "node:assert/strict";
import { test } from "node:test";
import { nothingUsed, runCall, type CapabilityContext } from "./capabilities.js";
import type { Capability } from "./graph.js";

const call = (use: string, text = "", details: { name: string; value: string }[] = []) => ({ use, text, details });

test("each capability is reported once, as it is first used, and only when it did something", async () => {
  const none = async () => {};
  const ctx: CapabilityContext = { state: { notes: "", tags: ["Quote"], quote: {} }, effects: { saveQuote: none, addNote: none, addTag: none }, savedReplies: [], pageData: async () => "", findPhotos: async () => [] };
  const config = { capabilities: { savedReplies: true, pageData: false, quote: true, photo: true, note: true, tag: true, handover: true as const }, details: ["Item"] };
  const told: Capability[][] = [];
  const used = nothingUsed(async (order) => void told.push(order));
  for (const c of [
    call("read_saved_replies"),
    call("read_saved_replies"),
    call("read_page_data"), // not one of its capabilities
    call("tag_chat", "quote"), // already there
    call("save_quote_details", "", [{ name: "Colour", value: "red" }]), // not a detail it collects
    call("save_quote_details", "", [{ name: "item", value: "lattes" }]),
    call("write_note", "Likes oat milk"),
  ])
    await runCall(c, config, ctx, used);
  assert.deepEqual(told, [["savedReplies"], ["savedReplies", "quote"], ["savedReplies", "quote", "note"]]);
  assert.deepEqual(used.order, ["savedReplies", "quote", "note"]);
});
