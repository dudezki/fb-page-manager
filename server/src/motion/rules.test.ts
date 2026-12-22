import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { billedSeconds, keepAiLabel, clipProblem, estimateUsd, friendlyMotionError, pictureUsable, pricesFromModelEntry, reportedCost, verifyGatewaySignature } from "./rules.js";

const clip = (sec: number | null, w = 1080, h = 1920, bytes = 20e6) => ({ sec, width: w, height: h, bytes });

test("clipProblem enforces Kling's length, size and dimension limits", () => {
  assert.equal(clipProblem(clip(12), "video"), null);
  assert.match(clipProblem(clip(2.4), "video")!, /at least 3 seconds/);
  assert.match(clipProblem(clip(16), "video")!, /up to 15 seconds/);
  assert.equal(clipProblem(clip(15), "video"), null);
  assert.equal(clipProblem(clip(15.08), "video"), null); // container rounding after a cut
  assert.match(clipProblem(clip(12), "image")!, /up to 10 seconds/);
  assert.match(clipProblem(clip(12, 1080, 1920, 120 * 1024 ** 2), "video")!, /100 MB/);
  assert.match(clipProblem(clip(12, 320, 640), "video")!, /340 pixels/);
  assert.match(clipProblem(clip(12, 4096, 2160), "video")!, /3850/);
  assert.match(clipProblem(clip(null), "video")!, /length/);
});

test("billing rounds up and caps at the orientation's maximum", () => {
  assert.equal(billedSeconds(12, "video"), 12);
  assert.equal(billedSeconds(12.2, "video"), 13);
  assert.equal(billedSeconds(20, "video"), 15);
  assert.equal(billedSeconds(14, "image"), 10);
  assert.equal(estimateUsd(12, "video", 0.126), 1.512);
});

test("prices come from the model entry, with fallbacks", () => {
  const entry = { pricing: { video_duration_pricing: [{ mode: "std", cost_per_second: "0.2" }, { mode: "pro", cost_per_second: "nope" }] } };
  assert.deepEqual(pricesFromModelEntry(entry), { std: 0.2, pro: 0.168 });
  assert.deepEqual(pricesFromModelEntry(null), { std: 0.126, pro: 0.168 });
});

test("only JPEG and PNG pictures are usable", () => {
  assert.equal(pictureUsable("image/jpeg"), true);
  assert.equal(pictureUsable("image/png"), true);
  assert.equal(pictureUsable("image/webp"), false);
  assert.equal(pictureUsable(null), false);
});

test("verifyGatewaySignature accepts a fresh valid signature and refuses the rest", () => {
  const secret = "whsec_test";
  const raw = Buffer.from('{"type":"video.generation.completed","data":{"jobId":"job_1"}}');
  const now = 1_800_000_000;
  const sign = (t: number, body = raw, key = secret) => `t=${t},v1=${crypto.createHmac("sha256", key).update(`${t}.`).update(body).digest("hex")}`;
  assert.equal(verifyGatewaySignature(sign(now), raw, secret, now), true);
  assert.equal(verifyGatewaySignature(sign(now - 1000), raw, secret, now), false, "stale");
  assert.equal(verifyGatewaySignature(sign(now, Buffer.from("{}")), raw, secret, now), false, "other body");
  assert.equal(verifyGatewaySignature(sign(now, raw, "other"), raw, secret, now), false, "other key");
  assert.equal(verifyGatewaySignature(undefined, raw, secret, now), false);
  assert.equal(verifyGatewaySignature(sign(now), raw, null, now), false);
  assert.equal(verifyGatewaySignature("t=abc,v1=zz", raw, secret, now), false);
});

test("reportedCost reads a gateway cost when present", () => {
  assert.equal(reportedCost({ gateway: { cost: "1.5" } }), 1.5);
  assert.equal(reportedCost({ gateway: { marketCost: 0.9 } }), 0.9);
  assert.equal(reportedCost({ gateway: {} }), null);
  assert.equal(reportedCost(undefined), null);
});

test("friendlyMotionError maps common failures to plain words", () => {
  assert.match(friendlyMotionError("Insufficient credits"), /AI Gateway credit/);
  assert.match(friendlyMotionError("429 rate limit"), /busy/);
  assert.match(friendlyMotionError("no person detected in video"), /person in it/);
  assert.match(friendlyMotionError("something odd"), /something odd/);
});

test("keepAiLabel keeps #AIGenerated through a caption rewrite", () => {
  assert.deepEqual(keepAiLabel(["#Fantasy"], ["#AIGenerated"]), ["#Fantasy", "#AIGenerated"]);
  assert.deepEqual(keepAiLabel(["#aigenerated"], ["#AIGenerated"]), ["#aigenerated"]);
  assert.deepEqual(keepAiLabel(["#Fantasy"], ["#Old"]), ["#Fantasy"]);
});
