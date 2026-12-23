import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { ATTACHMENT_TEXT, parseWebhook, runMark, verifyChallenge, verifySignature } from "./webhook.js";

const SECRET = "test-app-secret-0123456789";
const sign = (raw: Buffer, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;

test("accepts a body signed with the app secret", () => {
  const raw = Buffer.from('{"object":"page","entry":[]}');
  assert.equal(verifySignature(raw, sign(raw), SECRET), true);
  assert.equal(verifySignature(raw, sign(raw).toUpperCase().replace("SHA256=", "sha256="), SECRET), true);
});

test("refuses a wrong, missing or malformed signature, or no secret", () => {
  const raw = Buffer.from('{"object":"page","entry":[]}');
  assert.equal(verifySignature(raw, sign(raw, "another-secret-0123456"), SECRET), false);
  assert.equal(verifySignature(Buffer.from(`${raw} `), sign(raw), SECRET), false); // body changed after signing
  assert.equal(verifySignature(raw, undefined, SECRET), false);
  assert.equal(verifySignature(raw, "sha1=abc", SECRET), false);
  assert.equal(verifySignature(raw, "sha256=zz", SECRET), false);
  assert.equal(verifySignature(raw, sign(raw), undefined), false);
});

test("echoes the challenge only for subscribe with the right token", () => {
  const token = "verify-token-0123456789";
  assert.equal(verifyChallenge({ "hub.mode": "subscribe", "hub.verify_token": token, "hub.challenge": "12345" }, token), "12345");
  assert.equal(verifyChallenge({ "hub.mode": "subscribe", "hub.verify_token": "wrong-token-0123456789", "hub.challenge": "1" }, token), null);
  assert.equal(verifyChallenge({ "hub.mode": "unsubscribe", "hub.verify_token": token, "hub.challenge": "1" }, token), null);
  assert.equal(verifyChallenge({ "hub.mode": "subscribe", "hub.verify_token": token, "hub.challenge": "1" }, undefined), null);
});

test("parses Messenger messages and echoes", () => {
  const events = parseWebhook({
    object: "page",
    entry: [
      {
        id: "PAGE1",
        time: 1766300000000,
        messaging: [
          { sender: { id: "PSID9" }, recipient: { id: "PAGE1" }, timestamp: 1766300000000, message: { mid: "m_1", text: "omg where is that café??" } },
          { sender: { id: "PAGE1" }, recipient: { id: "PSID9" }, timestamp: 1766300001000, message: { mid: "m_2", text: "Hi!", is_echo: true } },
          { sender: { id: "PSID9" }, recipient: { id: "PAGE1" }, timestamp: 1766300002000, message: { mid: "m_3", attachments: [{ type: "image" }] } },
          { sender: { id: "PSID9" }, recipient: { id: "PAGE1" }, timestamp: 1766300003000, read: { watermark: 1 } },
        ],
      },
    ],
  });
  assert.equal(events.length, 3);
  assert.deepEqual(events[0], { type: "message", pageId: "PAGE1", personId: "PSID9", fromPage: false, mid: "m_1", text: "omg where is that café??", attachments: [], at: new Date(1766300000000), appId: null, runId: null });
  assert.equal(events[1]!.type === "message" && events[1]!.fromPage && events[1]!.personId, "PSID9");
  assert.equal(events[2]!.type === "message" && events[2]!.text, ATTACHMENT_TEXT);
});

test("parses feed comments, telling top-level from replies", () => {
  const events = parseWebhook({
    object: "page",
    entry: [
      {
        id: "PAGE1",
        changes: [
          {
            field: "feed",
            value: { item: "comment", verb: "add", comment_id: "POST_C1", post_id: "PAGE1_POST", parent_id: "PAGE1_POST", from: { id: "U1", name: "Mika Reyes" }, message: "where is this café??", created_time: 1766300000 },
          },
          {
            field: "feed",
            value: { item: "comment", verb: "add", comment_id: "POST_C2", post_id: "PAGE1_POST", parent_id: "POST_C1", from: { id: "U2", name: "Jo Lim" }, message: "same question haha", created_time: 1766300060 },
          },
          { field: "feed", value: { item: "reaction", verb: "add", post_id: "PAGE1_POST" } },
          { field: "feed", value: { item: "comment", verb: "hide", comment_id: "POST_C1", post_id: "PAGE1_POST" } },
        ],
      },
    ],
  });
  assert.equal(events.length, 3);
  const [top, reply, hide] = events;
  assert.equal(top!.type === "comment" && top!.parentId, null);
  assert.equal(top!.type === "comment" && top!.at.getTime(), 1766300000000);
  assert.equal(reply!.type === "comment" && reply!.parentId, "POST_C1");
  assert.equal(hide!.type === "comment" && hide!.verb, "hide");
});

test("ignores other objects and junk", () => {
  assert.deepEqual(parseWebhook({ object: "instagram", entry: [{ id: "1", messaging: [] }] }), []);
  assert.deepEqual(parseWebhook(null), []);
  assert.deepEqual(parseWebhook({ object: "page", entry: "nope" }), []);
});

test("an echo names the automatic run that sent it, and only an echo can", () => {
  const run = "0b1f6a52-3c1e-4c53-9d2e-0f1f2a3b4c5d";
  const event = (message: object) => parseWebhook({ object: "page", entry: [{ id: "P", messaging: [{ sender: { id: "P1" }, recipient: { id: "P2" }, timestamp: 1766300000000, message: { mid: "m", text: "x", ...message } }] }] })[0] as { runId: string | null };
  assert.equal(event({ is_echo: true, metadata: runMark(run) }).runId, run);
  assert.equal(event({ is_echo: true, metadata: "something else" }).runId, null);
  assert.equal(event({ metadata: runMark(run) }).runId, null);
});
