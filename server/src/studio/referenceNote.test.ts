import assert from "node:assert/strict";
import { test } from "node:test";
import { referenceNote } from "./referenceNote.js";

test("a character's images: same person, but their clothes and backgrounds are not copied", () => {
  const note = referenceNote(3);
  assert.match(note, /^The reference images show this exact person\./);
  assert.match(note, /Do not copy the reference photos' clothes, backgrounds or poses: the clothes come from the description/);
});

test("no references, no note", () => {
  assert.equal(referenceNote(0), "");
});
