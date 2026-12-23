import assert from "node:assert/strict";
import { test } from "node:test";
import { referenceNote } from "./referenceNote.js";

test("a character alone: the reference photos' clothes are not copied", () => {
  const note = referenceNote({ character: 3, clothes: false, background: false });
  assert.match(note, /^The reference images show this exact person\./);
  assert.match(note, /Do not copy the reference photos' clothes, backgrounds or poses: the clothes come from the description/);
});

test("a picked hairstyle wins over the hair in the references", () => {
  const keepColour = referenceNote({ character: 3, hair: { colour: false } });
  assert.doesNotMatch(keepColour, /eye colour, hair and build/);
  assert.match(keepColour, /eye colour, hair colour and build\. Do not copy the hairstyle in the reference photos/);
  assert.match(referenceNote({ character: 3, hair: { colour: true } }), /eye colour and build\. Do not copy the hairstyle or hair colour/);
  assert.match(referenceNote({ character: 3 }), /eye colour, hair and build\. Do not copy the reference photos' clothes/);
});

test("no references, no note", () => {
  assert.equal(referenceNote({ character: 0, clothes: false, background: false }), "");
});

test("character, clothes and background are numbered in the order sent", () => {
  const note = referenceNote({ character: 3, clothes: true, background: true, name: "Kael" });
  assert.match(note, /^Images 1–3 show this exact person\./);
  assert.match(note, /Do not copy their clothes, backgrounds or poses\.\n/);
  assert.match(note, /Image 4 shows the clothes: dress Kael in exactly this outfit\./);
  assert.match(note, /Image 5 shows the place:/);
});

test("without a character, clothes and background start at image 1", () => {
  const note = referenceNote({ character: 0, clothes: true, background: true });
  assert.match(note, /^Image 1 shows the clothes: dress the person/);
  assert.match(note, /Image 2 shows the place:/);
});

test("a single character image reads naturally", () => {
  assert.match(referenceNote({ character: 1, clothes: false, background: true }), /^Image 1 shows this exact person\..*Do not copy its clothes, backgrounds or poses: the clothes come from the description.*\nImage 2 shows the place/s);
});

test("a clothes photo of someone else lends only the clothes, and a picked hairstyle still wins", () => {
  const note = referenceNote({ character: 2, clothes: true, background: true, name: "Kael", hair: { colour: true } });
  assert.match(note, /^Images 1–2 show .*Do not copy the hairstyle or hair colour in the reference photos/);
  assert.match(note, /Copy only the clothes from it, not the person wearing them, their hair/);
  assert.match(note, /Do not copy any people in it\./);
  assert.doesNotMatch(note, /the clothes come from the description/);
});
