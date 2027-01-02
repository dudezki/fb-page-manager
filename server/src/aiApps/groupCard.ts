import { signedGet } from "../batches/media.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { sameSecret } from "../sameSecret.js";
import { sha256 } from "../security.js";
import { newCode, onCard, type Card, type CardRow } from "./card.js";
import type { Caller, Connection } from "./connections.js";
import { approveGroup, declineGroup, getGroup, kick, retryGroup, scheduledPosts, stopGroup, videos, viewOf, type GroupView, type RowView } from "./groups.js";

/**
 * The card for several videos asked for at once (Figma 109): one row for each, one button for all. It is the same page
 * as the card for one request (cardHtml.ts) and is guarded the same way, by a code the app keeps from its AI.
 */

export type GroupAnswer = "yes" | "no" | "stop" | "retry" | "look";

export const groupLink = (id: string) => `${config.appUrl}/approve/list/${id}`;
const PICTURE_SECONDS = 3600;
/**
 * Posts are approved on the card unless the person keeps that to Page Manager. Deleting is the other way round: only
 * once they switched it on for this app, and the app showed that it keeps a card's code from its AI.
 */
const mayPress = (c: Connection, deleting: boolean) => (deleting ? c.deletesIn === "card" && c.cardState === "passed" : onCard(c, "publish_video"));

/** What can be pressed as the list stands. */
function buttonsOf(v: GroupView): NonNullable<Card["buttons"]> {
  const verb = v.deleting ? "Delete" : v.scheduling ? "Schedule" : "Post";
  // Red is for what can't be taken back.
  const kind = v.deleting ? "danger" : "first";
  if (v.phase === "asking") return [{ answer: "no", label: "Decline" }, { answer: "yes", label: `${verb} ${(v.deleting ? scheduledPosts : videos)(v.waiting)}`, kind }];
  if (v.phase === "stopped") return [{ answer: "yes", label: `${verb} the other ${v.waiting}`, kind }];
  if (v.phase === "posting" && v.stoppable) return [{ answer: "stop", label: "Stop the rest", kind: "danger" }];
  if (v.phase === "settled" && v.failed) return [{ answer: "retry", label: `Try ${v.failed} again`, kind }];
  return [];
}

const subOf = (r: RowView) => [r.page, r.state === "failed" || r.state === "unknown" ? r.reason : r.kind].filter(Boolean).join(" · ");

async function rowsOf(v: GroupView): Promise<{ rows: CardRow[]; missing: boolean }> {
  let missing = false;
  const rows = await Promise.all(
    v.rows.map(async (r): Promise<CardRow> => {
      const picture = r.thumb ? await signedGet(r.thumb, PICTURE_SECONDS).catch(() => ((missing = true), undefined)) : undefined;
      return { id: r.id, title: r.title, sub: subOf(r), ...(picture ? { picture } : {}), words: [r.state === "waiting" || r.state === "running" || r.state === "done" ? "" : r.reason, r.words].filter(Boolean).join("\n\n"), detail: r.detail, when: r.when, state: r.state, ...(r.mark ? { mark: r.mark } : {}), ...(r.url ? { url: r.url } : {}) };
    }),
  );
  return { rows, missing };
}

const TELL: Partial<Record<GroupView["phase"], string>> = {
  posting: "The person approved the list on the card, and it is going out now. get_videos_status shows how far it is. Don't send any of it again.",
  settled: "The person approved the list on the card, and it is through. get_videos_status shows each video's result. Don't send any of it again.",
  stopped: "The person stopped the list on the card. What was posted stays posted. Don't send the rest unless they ask.",
  declined: "The person said no. Don't send it again unless they ask.",
};
const TELL_DELETING: typeof TELL = {
  posting: "The person pressed the button on the card, and the scheduled posts are being deleted now. get_delete_status shows how far it is. Don't ask for any of them again.",
  settled: "The person pressed the button on the card, and the list is through. get_delete_status shows each post's result. Don't ask for any of them again.",
  stopped: "The person stopped the list on the card. What was deleted stays deleted. Don't ask for the rest unless they ask.",
  declined: "The person said no. Don't ask again unless they ask.",
};

/** The card for a list as it stands now. `fresh`: it gets a new code, and the one before stops working. */
export async function groupCardOf(id: string, caller: Caller, o: { fresh?: boolean; problem?: string } = {}): Promise<Card> {
  const c = caller.connection;
  const found = await getGroup(id, c.id);
  if (!found) return outOfDate(id);
  const v = viewOf(found.group, found.rows);
  const inApp = { label: "Open in Page Manager", url: groupLink(id) };
  const { rows, missing } = await rowsOf(v);
  const card: Card = { id, group: id, title: v.title, sub: v.places, ...(v.lead ? { lead: v.lead } : {}), rows, ...(v.deleting ? { bare: true } : {}), show: v.show, fold: v.fold, ...(v.phase === "asking" && v.ai ? { more: v.ai } : {}) };
  if (v.phase === "posting") card.poll = true;
  if (v.phase !== "asking") card.tell = (v.deleting ? TELL_DELETING : TELL)[v.phase];
  if (o.problem) card.note = { text: o.problem };
  const buttons = buttonsOf(v);
  // While it goes out the card keeps a code even with nothing to press: what comes next may have a button.
  if (!buttons.length && v.phase !== "posting") return card;
  if (!mayPress(c, v.deleting)) {
    if (!buttons.length) return card;
    const off = v.deleting && v.phase !== "posting" ? { note: { text: `Deleting from the chat is off for this app. Approve ${v.waiting === 1 ? "it" : `all ${v.waiting}`} on one page in Page Manager.` } } : {};
    return { ...card, ...(o.problem ? {} : off), link: inApp };
  }
  // Nobody approves what they can't see.
  if (missing && (v.phase === "asking" || v.phase === "stopped")) return { ...card, note: { text: "Nobody approves what they can’t see: look at them in Page Manager." }, link: inApp };
  if (buttons.length) card.buttons = buttons;
  card.unseen = inApp;
  card.where = { label: "Look in Page Manager", url: inApp.url };
  if (v.phase === "asking") card.ask = { verb: v.deleting ? "Delete" : v.scheduling ? "Schedule" : "Post", cant: v.rows.filter((r) => r.state === "cant").length, ...(v.deleting ? { one: "scheduled post", many: "scheduled posts" } : {}) };
  if (o.fresh === false) return card;
  const code = newCode();
  if ((await q("UPDATE ai_groups SET card_code = $2 WHERE id = $1 AND replaced_at IS NULL RETURNING id", [id, sha256(code)])).length) card.code = code;
  else delete card.buttons;
  return card;
}

const outOfDate = (id: string): Card => ({ title: "Page Manager", lead: { strong: "This card is out of date.", text: "This press sent nothing." }, link: { label: "Open in Page Manager", url: groupLink(id) }, settled: true });

/** A button on the card was pressed, or the card looks how far it is. Without the current code nothing happens. */
export async function answerGroupCard(caller: Caller, id: string, code: string, answer: GroupAnswer, leaveOut: string[]): Promise<{ card: Card; refused?: true }> {
  const { connection: c, user } = caller;
  const found = await getGroup(id, c.id);
  if (!found || found.rows.some((r) => !r.pageId || !caller.pageIds.includes(r.pageId))) return { card: outOfDate(id), refused: true };
  const v = viewOf(found.group, found.rows);
  const can = mayPress(c, v.deleting) ? buttonsOf(v).map((b) => b.answer as GroupAnswer) : [];
  // A look never needs the code and never gets one: it says how far the list is, with nothing to press.
  const held = (await one<{ card_code: string | null }>("SELECT card_code FROM ai_groups WHERE id = $1", [id]))?.card_code;
  const known = !!held && sameSecret(sha256(code), held);
  if (!known && (answer === "look" || !can.length)) {
    const { buttons: _b, code: _c, ask: _a, unseen: _u, ...seen } = await groupCardOf(id, caller, { fresh: false });
    return { card: can.length ? { ...seen, link: { label: "Open in Page Manager", url: groupLink(id) } } : seen };
  }
  if (!known) return { card: { ...outOfDate(id), title: v.title, sub: v.places }, refused: true };
  if (answer === "look" || !can.includes(answer)) {
    if (v.stoppable) kick(id); // whoever was sending may have run out of time
    return { card: await groupCardOf(id, caller, { fresh: false }) };
  }
  // Spent by this press, so two presses at once count as one.
  if (!(await q("UPDATE ai_groups SET card_code = NULL WHERE id = $1 AND card_code = $2 RETURNING id", [id, held])).length) return { card: { ...outOfDate(id), title: v.title, sub: v.places }, refused: true };
  try {
    if (answer === "yes") await approveGroup(id, user, leaveOut, c.clientName);
    else if (answer === "no") await declineGroup(id, user, c.clientName);
    else if (answer === "stop") await stopGroup(id);
    else await retryGroup(id, c, user);
  } catch (e) {
    // A fault of ours: the same card can try again.
    await q("UPDATE ai_groups SET card_code = $2 WHERE id = $1 AND card_code IS NULL", [id, held]).catch(() => {});
    throw e;
  }
  return { card: await groupCardOf(id, caller) };
}
