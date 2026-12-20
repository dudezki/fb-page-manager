import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_THUMB_BYTES, newKey, ownsKey, servableType, storedFileProblem } from "./media.js";

test("keys issued by newKey belong to their movie", () => {
  assert.ok(ownsKey("dragon-1a2b3c", newKey("dragon-1a2b3c", "My Movie (final)..mp4")));
  assert.ok(ownsKey("dragon-1a2b3c", newKey("dragon-1a2b3c", "")));
});

test("keys that leave the movie's folder are refused", () => {
  const id = "dragon-1a2b3c";
  for (const key of [
    `batches/${id}/../other-4d5e6f/0011223344556677-video.mp4`,
    `batches/${id}/../../other-bucket/file`,
    `batches/${id}/..`,
    `batches/${id}/sub/file.mp4`,
    `batches/${id}/`,
    `batches/${id}/%2e%2e/file`,
    `batches/other-4d5e6f/0011223344556677-video.mp4`,
    `batches/${id}x/file.mp4`,
  ]) {
    assert.equal(ownsKey(id, key), false, key);
  }
});

test("only accepted media types are served, never a page or a script", () => {
  assert.equal(servableType("video", "video/mp4"), "video/mp4");
  assert.equal(servableType("thumbnail", "image/PNG; charset=binary"), "image/png");
  for (const t of ["text/html", "text/javascript", "image/svg+xml", "application/octet-stream", "", null, undefined]) {
    assert.equal(servableType("thumbnail", t), null, String(t));
    assert.equal(servableType("video", t), null, String(t));
  }
  assert.equal(servableType("video", "image/jpeg"), null);
  assert.equal(servableType("thumbnail", "video/mp4"), null);
});

test("a stored file that was swapped after its check is refused", () => {
  const video = { size: 1000, contentType: "video/mp4" };
  assert.equal(storedFileProblem("video", video, 1000), null);
  assert.equal(storedFileProblem("video", video), null);
  assert.match(storedFileProblem("video", { ...video, size: 2000 }, 1000)!, /changed/);
  assert.match(storedFileProblem("video", { ...video, contentType: "text/html" }, 1000)!, /supported type/);
  assert.match(storedFileProblem("video", null, 1000)!, /missing/);
  assert.match(storedFileProblem("thumbnail", { size: MAX_THUMB_BYTES + 1, contentType: "image/jpeg" })!, /too large/);
  assert.equal(storedFileProblem("thumbnail", { size: 500, contentType: "image/webp" }), null);
});
