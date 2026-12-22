import assert from "node:assert/strict";
import { test } from "node:test";
import { referenceNote } from "./referenceNote.js";

test("a character's images: same person, but their clothes and backgrounds are not copied", () => {
  const note = referenceNote(3);
  assert.match(note, /^The reference images show this exact person\./);
  assert.match(note, /Do not copy the reference photos' clothes, backgrounds or poses: the clothes come from the description/);
});

test("a picked hairstyle wins over the hair in the references", () => {
  const keepColour = referenceNote(3, { colour: false });
  assert.doesNotMatch(keepColour, /eye colour, hair and build/);
  assert.match(keepColour, /eye colour, hair colour and build\. Do not copy the hairstyle in the reference photos/);
  assert.match(referenceNote(3, { colour: true }), /eye colour and build\. Do not copy the hairstyle or hair colour/);
  assert.match(referenceNote(3), /eye colour, hair and build\. Do not copy the reference photos' clothes/);
});

test("no references, no note", () => {
  assert.equal(referenceNote(0), "");
});
