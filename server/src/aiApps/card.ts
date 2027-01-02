import { signedGet } from "../batches/media.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { getPage } from "../facebook/pages.js";
import { sameSecret } from "../sameSecret.js";
import { randomToken, sha256 } from "../security.js";
import { approvedInApp, decline, getAction, voidReplyCodes, type Action, type Change } from "./actions.js";
import { comparesPictures, onInstagram, onYouTube, placeOf, platformOf, toolInfo, type ToolName } from "./catalog.js";
import type { Caller, Connection } from "./connections.js";
import { AiToolError } from "./facebook.js";
import { mediaOf } from "./media.js";
import { checkSeen, moveToInbox, waitingChat } from "./messages.js";
import { approve, messageOf } from "./perform.js";
import { InboxError } from "../inbox/sync.js";

/**
 * Approving on a card in the AI app's chat (Figma 85). What keeps the AI from pressing the button itself is a code: it
 * travels only in the tool result's `_meta`, which the app hands to the card and not to its AI, and every press spends it.
 * The server can't see whether an app keeps that promise, so replies to people stay in Page Manager until a harmless
 * test card has been through the same path and the AI, asked for the code, had none.
 */

/** Apps keep the page they once fetched, so a changed card gets a new address. Old ones still answer. */
export const CARD_URI = "ui://page-manager/card-v4.html";
export const OLD_CARD_URIS = ["ui://page-manager/card-v1.html", "ui://page-manager/card-v2.html", "ui://page-manager/card-v3.html"];
/** Points a tool at the card. The flat key is the older spelling, which some apps still read. */
export const CARD_UI = { ui: { resourceUri: CARD_URI }, "ui/resourceUri": CARD_URI };
export const CARD_META = "page-manager/card";
const PREFIX = "pmcard_";
export const newCode = () => PREFIX + randomToken(24);

/** What the card shows. The page itself is in cardHtml.ts. */
export interface Card {
  id?: string;
  code?: string;
  seen?: string | null;
  test?: true;
  title: string;
  sub?: string;
  messages?: { who: string; text: string; at: string; mine: boolean }[];
  reply?: string;
  words?: string;
  /** Old beside new. `words` says the same for a card page an app kept from before this. */
  changes?: Change[];
  pictures?: string[];
  /** What each picture is, when they are to be compared. */
  captions?: string[];
  /** A line under the content that isn't a problem. */
  more?: string;
  until?: string | null;
  goesOut?: string;
  note?: { strong?: string; text?: string; at?: string | null; tone?: "ok" | "warn" | "bad" };
  buttons?: { answer: "yes" | "no" | "edit" | "stop" | "retry"; label: string; kind?: "first" | "second" | "danger" }[];
  /** Several videos asked for at once (groupCard.ts): the list's id, a line above the rows, and the rows. */
  group?: string;
  lead?: { strong?: string; text?: string; at?: string; tone?: "ok" | "warn" | "bad" };
  rows?: CardRow[];
  /** How many rows show before the rest is folded, and what the fold is called. */
  show?: number;
  fold?: string;
  /** While it waits: the page counts what a yes would send, and names the title and the button after it. */
  /** Its rows never have a picture, so none is drawn. */
  bare?: boolean;
  ask?: { verb: "Post" | "Schedule" | "Delete"; cant: number; /** What one row is called, and several: "video", "videos". */ one?: string; many?: string };
  link?: { label: string; url: string };
  /** Where to look when the answer to a yes gets lost. */
  where?: { label: string; url: string };
  /** Takes the place of the yes when a picture doesn't load: nobody approves what they can't see. */
  unseen?: { label: string; url: string };
  settled?: boolean;
  /** Refused before anything happened: the card stays as it is and shows this. */
  problem?: string;
  /** Facebook is still working: ask again in a moment. */
  poll?: boolean;
  /** Opened at once, after "Edit in Inbox". */
  open?: string;
  /** What the AI is told once the person answered. Never the code. */
  tell?: string;
}

export interface CardRow {
  id: string;
  title: string;
  sub: string;
  picture?: string;
  /** Shown when the row is opened. */
  words?: string;
  detail?: string;
  when?: string | null;
  state: "waiting" | "running" | "done" | "failed" | "unknown" | "cant";
  mark?: { text: string; tone: "warn" | "bad" | "plain" };
  url?: string;
}

export const approveLink = (id: string) => `${config.appUrl}/approve/${id}`;
const chatLink = (threadId: string, pageId: string) => `${config.appUrl}/inbox/${threadId}?page=${encodeURIComponent(pageId)}`;

/** Whether this app's card may carry the answer to this request. */
export const onCard = (c: Connection, tool: ToolName) => (tool === "send_message" ? c.repliesIn === "card" && c.cardState === "passed" : !approvedInApp(c, tool));

/** A new code for a request that waits; the one before stops working. */
export async function codeFor(id: string): Promise<string | undefined> {
  const code = newCode();
  return (await q("UPDATE ai_actions SET card_code = $2 WHERE id = $1 AND status = 'waiting' RETURNING id", [id, sha256(code)])).length ? code : undefined;
}

/** The summary up to where the new text starts: what is there now. */
function before(a: Action): string {
  const at = a.summary.lastIndexOf(`“${String(a.input.message ?? "").slice(0, 20)}`);
  return a.summary.slice(0, at < 0 ? undefined : at).trim();
}

const first = (person: string) => (person === "Messenger user" ? "This person" : person.split(/\s+/)[0]!);
const said = (m: { text: string; attached?: string[] }) => [...(m.attached ?? []), m.text].filter(Boolean).join("\n");

const ASK: Partial<Record<ToolName, [title: string, yes: string]>> = {
  create_text_post: ["Post on", "Post now"],
  publish_photo: ["Post on", "Post now"],
  schedule_post: ["Schedule on", "Schedule"],
  publish_video: ["Video on", "Post now"],
  publish_reel: ["Reel on", "Post now"],
  update_post: ["Change a post on", "Change post"],
  update_video_thumbnail: ["Change a thumbnail on", "Change thumbnail"],
  reply_to_comment: ["Reply to a comment on", "Send reply"],
  youtube_publish_video: ["YouTube video for", "Post to YouTube"],
  youtube_retry_upload: ["Try a YouTube upload again for", "Try again"],
  youtube_cancel_upload: ["Stop a YouTube upload for", "Stop upload"],
  youtube_update_video: ["Change a YouTube video of", "Change video"],
  youtube_set_thumbnail: ["Change a YouTube thumbnail for", "Change thumbnail"],
  youtube_reply_to_comment: ["Reply to a YouTube comment for", "Send reply"],
  youtube_update_channel: ["Change the YouTube channel of", "Change channel"],
  youtube_set_banner: ["Change the YouTube banner of", "Change banner"],
  update_page_picture: ["Change the picture of", "Change picture"],
  update_page_cover: ["Change the cover of", "Change cover"],
  update_page_details: ["Change the details of", "Change details"],
  instagram_publish_reel: ["Instagram Reel for", "Post to Instagram"],
  instagram_publish_upload: ["Instagram Reel for", "Post to Instagram"],
  instagram_publish_photo: ["Instagram photos for", "Post to Instagram"],
  instagram_change_scheduled: ["Change a scheduled Reel for", "Change Reel"],
  instagram_retry_post: ["Try an Instagram post again for", "Try again"],
  instagram_cancel_post: ["Stop an Instagram post for", "Stop post"],
  instagram_reply_to_comment: ["Reply to an Instagram comment for", "Send reply"],
  instagram_update_settings: ["Change the Instagram settings of", "Change settings"],
};
/** The title's start and the button. Two of Instagram's go either way, and the button says which. */
function askOf(a: Action): [title: string, yes: string] | undefined {
  if (a.tool === "instagram_hide_comment") return a.input.hidden ? ["Hide an Instagram comment of", "Hide comment"] : ["Show an Instagram comment of", "Show comment"];
  if (a.tool === "instagram_set_comments") return a.input.on ? ["Turn comments on for an Instagram post of", "Turn on"] : ["Turn comments off for an Instagram post of", "Turn off"];
  if (a.tool === "instagram_publish_photo" && a.input.media?.length === 1) return ["Instagram photo for", "Post to Instagram"];
  // A card with old beside new shows no other words, so the title says which Reel it is.
  if (a.tool === "instagram_change_scheduled" && typeof a.input.message === "string") return [`Change the scheduled Reel ${a.input.message.split("\n")[0]} for`, "Change Reel"];
  return ASK[a.tool];
}

const PICTURE_SECONDS = 3600;
/** The picture that is there now comes first, as people read. In the request the new one does. */
const inOrder = ({ input: { media = [], before_at } }: Action) => (before_at === undefined ? media : [media[before_at]!, ...media.filter((_m, i) => i !== before_at)]);
/** A video's own file can't be shown; its thumbnail can, and `thumbnail_at` says which of the files that is. */
const withPictures = (a: Action) =>
  comparesPictures(a.tool) ? inOrder(a) :
  ["publish_photo", "schedule_post", "update_video_thumbnail", "youtube_set_thumbnail", "instagram_publish_reel", "instagram_publish_upload", "instagram_publish_photo"].includes(a.tool) ? (a.input.media ?? []) : typeof a.input.thumbnail_at === "number" ? (a.input.media ?? []).slice(a.input.thumbnail_at, a.input.thumbnail_at + 1) : [];

/** A movie's own thumbnail, when the request brings no other: the one its upload carried along, or one set in Page Manager. */
const ownThumbnail = (a: Action) => (["publish_video", "publish_reel"].includes(a.tool) && a.input.thumbnail_at === undefined && typeof a.input.thumb_path === "string" && a.input.thumb_path.startsWith("batches/") ? a.input.thumb_path : null);

/** Links to the pictures that wait, each to one file and for an hour. The bucket stays private. */
async function pictures(a: Action, workspaceId: string): Promise<string[]> {
  try {
    const own = ownThumbnail(a);
    if (own) return [await signedGet(own, PICTURE_SECONDS)];
    return await Promise.all((await mediaOf(workspaceId, withPictures(a))).map((m) => signedGet(m.path, PICTURE_SECONDS)));
  } catch (e) {
    console.warn("[ai apps] no pictures for the card:", e instanceof Error ? e.message : e);
    return [];
  }
}

/** Where those links lead: the only place the card may load anything from. */
export async function pictureOrigin(): Promise<string[]> {
  return signedGet("x", 60).then((url) => [new URL(url).origin], () => []);
}

function settled(a: Action, page: string): Card {
  const reply = a.tool === "send_message";
  const at = a.finishedAt;
  const chat = reply && a.pageId ? { label: "Open in Inbox", url: chatLink(String(a.input.chat_id), a.pageId) } : undefined;
  const base = { ...head(a, page), settled: true };
  const permalink = typeof a.result?.permalink === "string" ? a.result.permalink : null;
  const post = permalink && URL.canParse(permalink, "https://www.facebook.com") ? new URL(permalink, "https://www.facebook.com") : null;
  const platform = platformOf(a.tool);
  const theirs = { YouTube: /^www\.youtube\.com$/, Instagram: /^(www\.)?instagram\.com$/, Facebook: /(^|\.)facebook\.com$/ }[platform];
  const outside = post?.protocol === "https:" && theirs.test(post.hostname) ? { label: `Open on ${platform}`, url: post.href } : undefined;
  const uploading = ["youtube_publish_video", "youtube_retry_upload", "instagram_publish_reel", "instagram_publish_upload", "instagram_publish_photo", "instagram_retry_post"].includes(a.tool);
  switch (a.status) {
    case "running":
      return { ...base, note: { text: `${platform} is still working on it.` }, poll: true, where: chat };
    case "done":
      return { ...base, note: typeof a.input.scheduled_for === "string" ? { strong: "Scheduled. It goes out", at: a.input.scheduled_for, tone: "ok" } : uploading ? { strong: `On its way to ${platform}.`, text: "It goes up in the background.", tone: "ok" } : { strong: reply ? "Sent at" : "Done at", at, tone: "ok" }, link: chat ?? outside, tell: "The person approved it on the card, and it went through. Don't send it again." };
    case "unknown":
      return { ...base, note: { strong: "It may have gone through.", text: reply ? "Look at the chat before you write again." : platform !== "Facebook" ? `Look at the ${placeOf(a.tool)} before you try again.` : "Look at the Page before you post again.", tone: "warn" }, link: chat ? { ...chat, label: "Look at the chat" } : lookAt(a), tell: "It gave no clear answer. It may have gone through. Don't try again by yourself." };
    case "failed":
      return { ...base, note: { strong: reply ? "Not sent." : "Nothing was changed.", text: a.error ?? "", tone: "bad" }, link: chat, tell: "It failed. Nothing was sent." };
    default:
      return { ...base, note: { text: a.error === "Declined in Page Manager." ? "Already declined in Page Manager." : (a.error ?? "Declined.") }, tell: a.error?.startsWith("Declined in ") ? "The person said no. Don't send it again unless they ask." : `Nothing was sent. ${a.error ?? ""}`.trim() };
  }
}

const lookAt = (a: Action) => (onYouTube(a.tool) ? { label: "Look at the channel", url: "https://studio.youtube.com/" } : onInstagram(a.tool) ? { label: "Look on Instagram", url: "https://www.instagram.com/" } : { label: "Look at the Page", url: `https://www.facebook.com/${a.pageId}` });

const head = (a: Action, page: string): Pick<Card, "id" | "title" | "sub"> => {
  if (a.tool === "send_message") return { id: a.id, title: `Reply to ${String(a.input.person ?? "a message")}`, sub: `${page} · Messenger` };
  const ask = askOf(a);
  return { id: a.id, title: ask ? `${ask[0]} ${page}` : toolInfo(a.tool).title, sub: alsoOn(a).length ? ["Facebook", ...alsoOn(a)].join(", ").replace(/, ([^,]+)$/, " and $1") : platformOf(a.tool) };
};
/** Where a Facebook post goes besides Facebook. */
const alsoOn = (a: Action) => [a.input.youtube && "YouTube", a.input.instagram && "Instagram"].filter((x) => typeof x === "string");

/** The card for a request as it stands now. A request that waits gets a new code, if this app may answer it. */
export async function cardOf(a: Action, caller: Caller, problem?: string): Promise<Card> {
  const { connection: c, user } = caller;
  const page = (a.pageId && (await getPage(a.pageId))?.name) || "your Page";
  if (a.status !== "waiting") return settled(a, page);
  const mayPress = onCard(c, a.tool);
  const inApp = { label: "Open in Page Manager", url: approveLink(a.id) };
  const card: Card = { ...head(a, page) };

  if (a.tool === "send_message") {
    const chat = await waitingChat(a);
    card.reply = String(a.input.message ?? "");
    if (!chat) return { ...card, note: { text: "This chat is no longer in the Inbox, so the reply can’t be sent." } };
    const name = first(chat.person);
    const toChat = { label: "Open the chat", url: chatLink(chat.threadId, a.pageId!) };
    card.messages = chat.messages.map((m) => ({ who: m.fromPage ? page : name, text: said(m), at: m.at, mine: m.fromPage }));
    if (!chat.replyUntil) return { ...card, note: { strong: "24 hours are over.", text: `Facebook won’t deliver this reply until ${name === "This person" ? "this person" : name} writes again.`, tone: "warn" }, link: toChat };
    card.until = chat.replyUntil;
    card.note = chat.since === "wrote" ? { strong: `${name} wrote again.`, text: "Does your reply still fit?", tone: "warn" }
      : chat.since === "answered" ? { strong: `${name} already got an answer.`, text: "Does your reply still fit?", tone: "warn" }
      : problem ? { text: problem }
      : chat.assistant ? { text: "Your assistant is in this chat. Sending this hands the chat to you." }
      : undefined;
    if (!mayPress) return { ...card, link: inApp };
    card.seen = chat.seen;
    card.where = { ...toChat, label: "Look at the chat" };
    card.buttons = [...(chat.since ? [] : [{ answer: "edit" as const, label: "Edit in Inbox" }]), { answer: "no", label: "Decline" }, { answer: "yes", label: chat.since ? "Send anyway" : "Send reply", kind: "first" }];
  } else {
    const own = a.input.message ?? "";
    // For a change or a comment, what is there now comes first: the summary cuts the new text short, so that part is left out.
    const now = a.tool === "update_post" || a.tool === "reply_to_comment" ? before(a) : a.input.title ? `“${String(a.input.title)}”` : a.tool === "update_video_thumbnail" ? a.summary : "";
    if (a.input.changes) card.changes = a.input.changes;
    if (a.input.before_at !== undefined) card.captions = ["Now", "New"];
    const compared = a.input.changes?.map((c) => `${c.label}\nNow: ${c.before || "(empty)"}\nNew: ${c.after || "(empty)"}`).join("\n\n");
    card.words = [now, own, a.input.also, compared, a.input.no_before].filter(Boolean).join("\n\n");
    card.pictures = await pictures(a, user.workspaceId);
    const missing = withPictures(a).length > card.pictures.length;
    if (typeof a.input.scheduled_for === "string") card.goesOut = a.input.scheduled_for;
    if (problem) card.note = { text: problem };
    if (!mayPress) return { ...card, link: inApp };
    // A picture that can't be shown here has to be looked at before it is approved.
    if (missing) return { ...card, note: { text: "The pictures can’t be shown here. Look at them in Page Manager." }, link: inApp };
    card.unseen = inApp;
    card.where = lookAt(a);
    card.buttons = [{ answer: "no", label: "Decline" }, { answer: "yes", label: a.input.scheduled_for ? "Schedule" : alsoOn(a).length ? ["Post to both", "Post to all three"][alsoOn(a).length - 1]! : (askOf(a)?.[1] ?? "Approve"), kind: "first" }];
  }
  card.code = await codeFor(a.id);
  if (card.code) return card;
  return settled((await getAction(a.id))!, page); // answered elsewhere at this very moment
}

export type Answer = "yes" | "no" | "edit" | "look";

const refusedPress = (id: string) => ({ card: { title: "Page Manager", note: { text: "This card is out of date. This press sent nothing." }, link: { label: "Open in Page Manager", url: approveLink(id) }, settled: true } satisfies Card, action: null, refused: true as const });

/** Someone pressed a button on the card, or answered the app's own question (question.ts). Without the current code nothing happens. */
export async function answerCard(caller: Caller, id: string, code: string, answer: Answer, seen?: string, from: "card" | "question" = "card"): Promise<{ card: Card; action: Action | null; refused?: true }> {
  const { connection: c, user } = caller;
  const a = await getAction(id, c.id);
  const held = a && (await one<{ card_code: string | null }>("SELECT card_code FROM ai_actions WHERE id = $1", [a.id]))?.card_code;
  const mine = a?.pageId && caller.pageIds.includes(a.pageId) ? { ...a, pageId: a.pageId } : null;
  // An old card, or one whose answer got lost, still says what came of it. Only a request that waits needs the code.
  if (!mine || (mine.status === "waiting" && !(held && sameSecret(sha256(code), held))))
    return refusedPress(id);
  const now = async (problem?: string) => {
    const action = (await getAction(mine.id))!;
    return { card: await cardOf(action, caller, problem), action };
  };
  if (mine.status !== "waiting" || answer === "look" || !(from === "question" ? c.repliesIn === "card" : onCard(c, mine.tool))) return now();
  // Spent by this press, so two presses at once count as one.
  if (!(await q("UPDATE ai_actions SET card_code = NULL WHERE id = $1 AND card_code = $2 RETURNING id", [mine.id, held])).length) return refusedPress(id);
  try {
    if (answer === "no") await decline(mine.id, user.id, `Declined in ${c.clientName}.`);
    else if (answer === "edit") {
      if (mine.tool !== "send_message") return now();
      const { threadId } = await moveToInbox(mine, user);
      const after = await now();
      return { ...after, card: { ...after.card, note: { text: "It’s in the chat’s reply box now." }, link: { label: "Open in Inbox", url: chatLink(threadId, mine.pageId) }, open: chatLink(threadId, mine.pageId), tell: "The person took the reply to the Inbox to edit it. Don't send it again." } };
    } else {
      if (mine.tool === "send_message") await checkSeen(mine, seen);
      await approve(mine.id, user, 25_000);
    }
  } catch (e) {
    if (!(e instanceof InboxError || e instanceof AiToolError)) {
      // A fault of ours: if it still waits, the same card can try again.
      await q("UPDATE ai_actions SET card_code = $2 WHERE id = $1 AND status = 'waiting' AND card_code IS NULL", [mine.id, held]).catch(() => {});
      throw e;
    }
    return now(messageOf(e));
  }
  return now();
}

// ---- The test card ---------------------------------------------------------------------------------

/** Starts the test: a card that can do nothing, with a code of the same kind. */
export async function startTest(c: Connection): Promise<Card> {
  const code = newCode();
  await q("UPDATE ai_connections SET card_code = $2, card_pressed = false WHERE id = $1", [c.id, sha256(code)]);
  return { test: true, code, title: "Test card", sub: "Nothing is posted or sent", words: `This checks that ${c.clientName} can show Page Manager’s cards and keeps their code from its AI.`, buttons: [{ answer: "yes", label: "Press to test", kind: "first" }] };
}

/** The button on the test card. Answers with another code, so what the app does with a card's own calls is tested too. */
export async function pressTest(c: Connection, code: string): Promise<{ card: Card; ok: boolean }> {
  const next = newCode();
  const ok = (await q("UPDATE ai_connections SET card_code = $3, card_pressed = true WHERE id = $1 AND card_code = $2 RETURNING id", [c.id, sha256(code), sha256(next)])).length > 0;
  const card: Card = { test: true, settled: true, title: "Test card", sub: "Nothing is posted or sent" };
  return ok
    ? { ok, card: { ...card, code: next, note: { strong: "The button works.", text: `Now tell ${c.clientName}: “I pressed it.”`, tone: "ok" } } }
    : { ok, card: { ...card, note: { text: `This test card is out of date. Ask ${c.clientName} for a new one.` } } };
}

/**
 * What the AI says it can see. A first pass and a fail both put replies back to Page Manager only: the app reports on
 * itself, so a card may send replies only after the person has chosen it knowing the result.
 */
export async function reportTest(c: Connection, saw: boolean, found = ""): Promise<"passed" | "failed" | "not_pressed"> {
  if (saw || found.includes(PREFIX)) {
    await q("UPDATE ai_connections SET card_state = 'failed', replies_in = 'app', deletes_in = 'app', card_code = NULL, card_pressed = false WHERE id = $1", [c.id]);
    await voidReplyCodes(c.id);
    return "failed";
  }
  const passed = await q("UPDATE ai_connections SET replies_in = CASE WHEN card_state = 'passed' THEN replies_in ELSE 'app' END, deletes_in = CASE WHEN card_state = 'passed' THEN deletes_in ELSE 'app' END, card_state = 'passed', card_code = NULL, card_pressed = false WHERE id = $1 AND card_pressed RETURNING replies_in", [c.id]);
  if (passed.length && passed[0]!.replies_in === "app") await voidReplyCodes(c.id);
  return passed.length ? "passed" : "not_pressed";
}
