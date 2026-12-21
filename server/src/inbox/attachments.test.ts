import assert from "node:assert/strict";
import { test } from "node:test";
import { attachmentText, fromGraphComment, fromGraphMessage, fromWebhookMessage } from "./attachments.js";

test("Graph message attachments: photos, videos, files and stickers", () => {
  const list = fromGraphMessage({
    sticker: "https://scontent.xx.fbcdn.net/sticker.png",
    attachments: {
      data: [
        { mime_type: "image/jpeg", image_data: { url: "https://scontent.xx.fbcdn.net/a.jpg", preview_url: "https://scontent.xx.fbcdn.net/a_s.jpg", width: 960, height: 1280 } },
        { mime_type: "video/mp4", video_data: { url: "https://video.xx.fbcdn.net/v.mp4", preview_url: "https://scontent.xx.fbcdn.net/v.jpg" } },
        { mime_type: "application/pdf", name: "menu.pdf", file_url: "https://cdn.fbsbx.com/menu.pdf" },
        { mime_type: "image/png", image_data: { url: "javascript:alert(1)" } },
      ],
    },
  });
  assert.deepEqual(
    list.map((a) => [a.kind, a.name ?? null]),
    [["sticker", null], ["image", null], ["video", null], ["file", "menu.pdf"]],
  );
  assert.equal(list[1]!.width, 960);
});

test("comment attachments and webhook attachments", () => {
  assert.deepEqual(fromGraphComment({ attachment: { type: "photo", media: { image: { src: "https://scontent/x.jpg", width: 10, height: 20 } } } }), [
    { kind: "image", url: "https://scontent/x.jpg", width: 10, height: 20 },
  ]);
  assert.deepEqual(fromGraphComment({}), []);
  assert.deepEqual(
    fromWebhookMessage({ attachments: [{ type: "image", payload: { url: "https://scontent/y.jpg" } }, { type: "location", payload: {} }] }),
    [{ kind: "image", url: "https://scontent/y.jpg" }],
  );
  assert.equal(attachmentText([{ kind: "image", url: "https://a" }, { kind: "image", url: "https://b" }]), "Sent 2 photos");
  assert.equal(attachmentText([]), "Sent an attachment");
});
