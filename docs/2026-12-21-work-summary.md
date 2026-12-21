# Work summary: 21–22 December 2026

The app grew from a video uploader into a persona studio for a Facebook Page. It can now make AI photo posts in a character's voice, keep the Page's image library and profile data, and answer Messenger chats and Page comments. Everything below is deployed to production (fb.dudezkie.app). Each screen was drawn and approved first in the Figma file "Page Manager — Dashboard Concept".

## What shipped

| Area | What it does | Figma frames |
| --- | --- | --- |
| Characters | AI personas per Page, each with a look, a caption voice and a reference set of images, so the same person appears in every picture. | (none drawn) |
| Post (compose) | A draft that saves as you work. It makes a photo from a prompt (with the character, plus optional clothes and background reference photos) or takes an upload, writes the caption with AI, and posts to the Page now. | 24, 24b–24f |
| Posted details | A read-only page for a posted photo post: facts, prompt, image and the other drafts, references, caption, Facebook preview, and live likes, comments, shares and views. | 28, 28b–28f |
| Posts list | Drafts and Posted tabs. Shown as a detailed **List**, a **Grid** or **Masonry**, with model, images made, AI cost, character and author for each post. A docked status bar totals the AI spend. | 29, 29b–29d |
| Assets | The Page's image library: upload, delete, start a post from an image, add one to a character's set. | 25 |
| Page data | The Page's bio (saved to Facebook), persona facts, audience notes, AI suggestions and a content plan. | 26, 26b |
| Inbox | Messenger chats and Page comments, AI reply drafts in a floating reply box (rewrites shown as a diff), send, hide or like comments, and notes on people. | 27, 27b–27d |

Who can do what is in the role table in [DEPLOY.md](../DEPLOY.md). Most new areas are super admin only. In the Inbox, contributors can work on their assigned Pages, and each sent reply records who sent it.

## Posts list views (last change of the day)

- **Data:** `GET /api/pages/:id/photo-posts` now returns a `summary` for each post: the character, the author, the chosen image's model, AI images made, their total cost and a per-model breakdown. It's one query over `photo_posts`, `characters`, `users` and `ai_images`, and needs no schema change. The folding logic lives in `server/src/studio/postSummary.ts` and has unit tests.
- **AI cost:** counts every AI image made for the post, kept or not. Uploads cost nothing. The cost of writing captions isn't stored, so it isn't included.
- **Views:** the last view chosen is remembered on each device (`localStorage` key `postsView`). Hovering or focusing a Grid tile or Masonry card shows its details (`PostHoverCard.vue`).
- **Status bar:** fixed to the bottom of the content column and full width, sitting above the tab bar on phones. It hides when there's nothing to report.

## Configuration still needed

- **Inbox:** set `META_APP_SECRET` and `META_WEBHOOK_VERIFY_TOKEN`, then grant the Page token the messaging and comment permissions. See [inbox-integration.md](inbox-integration.md).
- **Replying to Messenger after 24 hours:** this needs Meta's Human Agent permission, which isn't approved yet. Until then the reply box offers "Copy and open Facebook".

## Known limits and open items

- **Likes and views:** the Posts list doesn't show them, because each post would need its own Facebook calls. They appear on the post's own page.
- **Caption model and cost:** not stored, so not shown anywhere.
- **"Gone from Facebook":** a post deleted on Facebook isn't detected in the list.
- **Not built yet:** scheduling photo posts, and "Use as new draft" from a posted post.
- **Floating status bars:** Assets and Page data still use a status bar that floats on short pages. The docked fix from Posts should be applied there too.
- **Not checked:** the Posts List, Grid and Masonry views have not yet been viewed signed in with real posts.

## Checks run

- `npm run test`: 59 of 59 pass (server).
- `npm run build` and the type checks for both workspaces pass.
- Production deployment is Ready, and the live bundle contains the new Posts views.
