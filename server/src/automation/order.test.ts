import assert from "node:assert/strict";
import test from "node:test";
import { inReplyOrder, whoAnswered } from "./order.js";

const at = (n: number) => new Date(1_766_000_000_000 + n * 1000);
const item = (fbId: string, n: number, o: { page?: boolean; auto?: boolean; by?: string } = {}) => ({ fbId, fromPage: !!(o.page || o.auto), automated: !!o.auto, sentByName: o.by ?? null, createdAt: at(n).toISOString() });
const ids = (l: { fbId: string }[]) => l.map((i) => i.fbId).join(" ");

test("the assistant's own reply is not someone answering", () => {
  assert.equal(whoAnswered([item("m1", 1), item("r1", 3, { auto: true })], at(2)), null);
  assert.equal(whoAnswered([item("m1", 1), item("r1", 3, { page: true })], at(2)), "a person");
  assert.equal(whoAnswered([item("r1", 3, { page: true, by: "Ana" })], at(2)), "Ana");
  assert.equal(whoAnswered([item("r0", 1, { page: true })], at(2)), null, "before their message");
});

test("a message sent while a reply was on its way still counts as unanswered", () => {
  const items = [item("m1", 1), item("m2", 2), item("r1", 3, { auto: true }), item("m3", 4)];
  assert.equal(ids(inReplyOrder(items, new Map([["r1", "m1"]]))), "m1 r1 m2 m3");
});

test("a photo moves with its text, and unknown replies stay where they are", () => {
  const items = [item("m1", 1), item("p1", 3, { auto: true }), item("m2", 4), item("r1", 5, { auto: true })];
  assert.equal(ids(inReplyOrder(items, new Map([["r1", "m1"]]))), "m1 p1 r1 m2");
  assert.equal(ids(inReplyOrder([item("m1", 1), item("r9", 2, { auto: true }), item("h", 3, { page: true }), item("m2", 4)], new Map())), "m1 r9 h m2");
  assert.equal(ids(inReplyOrder([item("r0", 1, { auto: true }), item("m2", 2)], new Map([["r0", "gone"]]))), "r0 m2");
});
