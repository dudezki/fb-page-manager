import assert from "node:assert/strict";
import { test } from "node:test";
import { playLink } from "./playLink.js";

test("playLink keeps an https link on Facebook's media servers", () => {
  const link = "https://video.fmnl4-1.fna.fbcdn.net/v/t42/1.mp4?oh=a&oe=b";
  assert.equal(playLink(link), link);
  assert.equal(playLink("https://fbcdn.net/v.mp4"), "https://fbcdn.net/v.mp4");
});

test("playLink refuses anything else", () => {
  for (const bad of [undefined, null, 5, "", "not a link", "http://video.xx.fbcdn.net/v.mp4", "https://evilfbcdn.net/v.mp4", "https://fbcdn.net.evil.com/v.mp4", "javascript:alert(1)", "https://www.facebook.com/watch"])
    assert.equal(playLink(bad), null, String(bad));
});
