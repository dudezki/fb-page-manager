import { inputRequired, inputResponse, type InputRequiredResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getPage } from "../facebook/pages.js";
import { decline, getAction, type Action } from "./actions.js";
import { answerCard, codeFor, type Card } from "./card.js";
import type { Caller, Connection } from "./connections.js";
import { waitingChat } from "./messages.js";

/**
 * "Send this reply?" asked by the AI app itself, in the chat (MCP elicitation). The app draws the question and returns
 * the person's answer beside the tool call, in a field the AI can't fill in. Only an app that says it can ask, on that very call,
 * is given a question; no answer, or anything unclear, sends nothing.
 *
 * The question has no fields, so the app's own Accept sends and its Deny doesn't: one press. An app might accept such a
 * question without showing it, so an answer quicker than anyone reads sends nothing and is asked again with a choice to make.
 */

const KEY = "send_reply";
const ROUNDS = 5;
const LONGEST = 4000;
const READING_MS = 1500;

/** What the app needs to do with a call for a question to reach the person, and to come back. */
export interface Asking {
  mcpReq: { envelope?: object; inputResponses?: Record<string, unknown>; requestState: () => unknown };
}

/** Travels through the app and back, so nothing in it is trusted: the code is checked against its hash and spent by one answer. */
const State = z.object({ id: z.uuid(), code: z.string().max(100), seen: z.string().max(80).nullable(), round: z.number().int().min(1).max(ROUNDS), at: z.number(), choose: z.boolean() });
type State = z.infer<typeof State>;

const Caps = z.object({ "io.modelcontextprotocol/clientCapabilities": z.object({ elicitation: z.record(z.string(), z.unknown()) }) });
/** An empty object is the older way to say "forms". */
export function canAsk(ctx: Asking): boolean {
  const asks = Caps.safeParse(ctx.mcpReq.envelope).data?.["io.modelcontextprotocol/clientCapabilities"].elicitation;
  return !!asks && ("form" in asks || !Object.keys(asks).length);
}

/** Whether replies may be sent from this app's chat at all. A card needs its passed test on top (card.ts). */
export const inChat = (c: Connection) => c.repliesIn === "card";

/** The question for a reply that waits. Null when it can't be sent now, or no longer waits. */
export async function askToSend(a: Action, round = 1, problem?: string, choose = false): Promise<InputRequiredResult | null> {
  if (a.status !== "waiting" || a.tool !== "send_message" || round > ROUNDS) return null;
  const chat = await waitingChat(a);
  if (!chat?.replyUntil) return null;
  const page = (await getPage(a.pageId!))?.name ?? "your Page";
  // Strangers write these: on one line, and without closing the quotes, so their text can't pass for ours.
  const flat = (s: string) => s.replace(/\s+/g, " ").replace(/[“”]/g, '"').trim();
  const person = flat(chat.person);
  const message = [
    problem ?? (chat.since === "wrote" ? `${person} wrote again. Does your reply still fit?` : chat.since === "answered" ? `${person} already got an answer. Does your reply still fit?` : ""),
    ...chat.messages.map((m) => `${m.fromPage ? page : person} wrote: “${flat([m.text, ...(m.attached ?? []).map((x) => `[${x}]`)].join(" "))}”`),
    `Your reply as ${page}: “${String(a.input.message ?? "")}”`,
    chat.assistant && "Your assistant is in this chat. Sending this hands the chat to you.",
    !choose && `Accept sends this to ${person} right away.`,
  ].filter(Boolean).join("\n\n");
  // The person has to see all of it. What doesn't fit is approved in Page Manager.
  if (message.length > LONGEST) return null;
  const code = await codeFor(a.id);
  if (!code) return null;
  return inputRequired({
    inputRequests: {
      [KEY]: inputRequired.elicit({
        message,
        requestedSchema: {
          type: "object",
          // No default: this form is for when it must be a choice someone made.
          properties: !choose ? {} : { answer: { type: "string", title: `Send this to ${person}?`, oneOf: [{ const: "send", title: "Send it" }, { const: "no", title: "Don’t send" }] } },
          ...(choose ? { required: ["answer"] } : {}),
        },
      }),
    },
    requestState: JSON.stringify({ id: a.id, code, seen: chat.seen, round, at: Date.now(), choose } satisfies State),
  });
}

/** Whether this call brings an answer back. */
export const isAnswer = (ctx: Asking) => ctx.mcpReq.inputResponses !== undefined || ctx.mcpReq.requestState() !== undefined;

export type Outcome = { again: InputRequiredResult } | { action: Action; card?: Card } | { refused: true };

/** Takes the answer to a question. `same` is what this call asks to send: an answer never counts for another text. */
export async function takeAnswer(caller: Caller, ctx: Asking, same: { page_id: string; chat_id: string; message: string }): Promise<Outcome> {
  const raw = ctx.mcpReq.requestState();
  let given: unknown;
  try {
    given = typeof raw === "string" ? JSON.parse(raw) : undefined;
  } catch {
    given = undefined;
  }
  const state = State.safeParse(given).data;
  const a = state && (await getAction(state.id, caller.connection.id));
  if (!state || !a || a.tool !== "send_message" || a.pageId !== same.page_id || a.input.chat_id !== same.chat_id || (a.status === "waiting" && a.input.message !== same.message)) return { refused: true };
  const said = inputResponse(ctx.mcpReq.inputResponses, KEY);
  const choice = said.kind !== "elicit" ? null : said.action === "decline" ? "no" : said.action === "accept" ? (said.content?.answer ?? (state.choose ? null : "accept")) : null;
  // Closed, timed out or unclear: it keeps waiting, and nothing is sent.
  if (choice !== "accept" && choice !== "send" && choice !== "no") return { action: a };
  // A no counts even from an older question: it can only keep something from being sent.
  if (choice === "no") {
    await decline(a.id, caller.user.id, `Declined in ${caller.connection.clientName}.`);
    return { action: (await getAction(a.id))! };
  }
  if (choice === "accept" && a.status === "waiting" && Date.now() - state.at < READING_MS) {
    const again = inChat(caller.connection) ? await askToSend(a, state.round + 1, undefined, true) : null;
    return again ? { again } : { action: a };
  }
  const r = await answerCard(caller, a.id, state.code, "yes", state.seen ?? undefined, "question");
  if (r.refused || !r.action) return { refused: true };
  if (r.action.status === "waiting" && inChat(caller.connection)) {
    const again = await askToSend(r.action, state.round + 1, r.card.note?.strong ? undefined : r.card.note?.text, state.choose);
    if (again) return { again };
  }
  return { action: r.action, card: r.card };
}
