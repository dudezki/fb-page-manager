# Page Manager: deploy and operate

## What runs where
- **Vercel static site**: the Vue app in `web/dist`.
- **Vercel Function** `api/index.js`: the Fastify API (`server/dist`), max 300 s per request.
- **Vercel Function** `api/live.js`: the WebSocket `/api/live` that keeps comment and message counts current. One per open tab, renewed about every 280 s. It checks the session, the origin and the person's Pages on connect, and the session and Pages again every 25 s. Without it (`LIVE_SOCKET=off`, or a network that blocks it) the app checks `GET /api/inbox/counts` every 15 s. See `docs/live-notifications-plan.md`. A tab nobody has touched for 15 minutes stops asking for anything until it is used again (`web/src/lib/attention.ts`), because Neon bills for every hour the database is awake; running uploads and video jobs carry on. New repeating requests in the web app must check `isAway()`.
- **Neon Postgres**: users, invites, sessions, Pages (tokens AES-256-GCM encrypted), movies, stats, settings.
- **Cloudflare R2 (private bucket)**: uploaded videos and thumbnails. The API signs a short-lived upload URL per file (6 hours; videos over 64 MB go up in 64 MB parts, 4 at a time), the browser uploads straight to R2, and the API then checks the stored file's type and size. The bucket is never public: files are only readable through the signed-in API. A movie's video is deleted from R2 once it is on Facebook. AI artwork drafts, character images and photo-post images are stored in Postgres, not R2.
- **Vercel AI Gateway, motion videos** (Upload → Motion): the API starts a Kling motion control job (`klingai/kling-v3.0-motion-control`) with signed 2-hour GET links to the picture and to the clip, both in R2 (`motion/<id>/`); AI Gateway refuses job requests over 300 KB, so nothing is sent inline. The picture is a copy of one of the character's, or one the super admin uploaded for that video only (browser → signed PUT, then checked on the server: JPEG or PNG, under 10 MB, at least 300 px a side, 2:5 to 5:2). Either is deleted with the clip. AI Gateway calls the public webhook `/api/webhooks/motion/<id>` when the job ends; the request is trusted only with a valid `x-ai-gateway-signature` (HMAC-SHA256, per-job secret, 5-minute window) whose job id matches. The open page also checks the status every 10 seconds, so a missed webhook only delays the result. The finished video is copied into R2 and becomes a normal upload with "Save as upload", tagged #AIGenerated.
- **Vercel Cron**: `/api/cron/sync` once a day (21:00 UTC) syncs Page stats, marks stuck uploads failed, and cleans expired sessions. Each Page sync (cron or **Sync now**) also looks up published movies that Facebook did not list, up to 25 per sync; one whose video no longer exists becomes **Removed**, and goes back to Published if Facebook lists it again.

## Roles
Everything below is inside one workspace. A workspace has one super admin (its owner), its own Pages, people, settings, saved outfits and AI spend, and nobody can see or change another's. The workspace comes from the sign-in session, never from the request, and work with no workspace open stops with an error instead of guessing (`server/src/workspace.ts`). `server/src/isolation.test.ts` tries every address of the server from a second workspace; a new route needs a case there.

The **platform admin** is the first workspace's super admin (`users.is_platform_admin`). Only they answer access requests and edit the built-in wardrobe that every workspace shares; the role gives no way into other workspaces. The app's own AI keys serve only the first workspace. Any other adds its own (`workspace_ai_keys`, `server/src/ai/workspaceKeys.ts`), or AI is off there.

| | Super admin | Contributor |
|---|---|---|
| Pages, tokens, workspace defaults, the workspace's AI keys, each Page's persona, instruction, rules, model, time zone and AI Gateway key | ✓ | – |
| Draft a caption instruction with AI (Settings → a Page → Generate with AI) | ✓ | – |
| Invite people, assign Pages, set daily limits | ✓ | – |
| Answer access requests (Settings › People; platform admin only): approve with an invite, or decline. Anyone can ask from the sign-in page (`/request-access`); the super admin gets an email, up to 20 a day | ✓ | – |
| Publish and schedule | ✓ | – |
| Generate the Home AI strategy | ✓ | – |
| See everyone's uploads, views and AI artwork spend on Home (all Pages, super admin included) | ✓ | – |
| Upload movies, write descriptions, generate captions | ✓ (no limits) | Assigned Pages only, within daily limits |
| Movie thumbnails: upload an image or take a frame, add text to it (each person can save a default text setup per Page, for themselves only), generate AI artwork | ✓ (no limits) | Own movies on assigned Pages; AI artwork shares the Page's 20-a-day cap |
| Characters (Assets › Characters; AI personas per Page): create, draft with AI, build each one's reference set | ✓ | – |
| Rate an AI caption (1 to 5 stars, averaged per text model) | ✓ | Captions they asked for |
| Photo and text posts (New post › Photo or Text): generate or upload the photo, or post text only; write it with AI, post now or schedule | ✓ | – |
| Motion videos (Upload → Motion): move a character with Kling motion control, save the result as an upload; set the monthly limit in Settings | ✓ | – |
| Assets: the Page's image library (generate or upload an image, delete, start a post from an image, add one to a character's set, reuse a photo's setup) | ✓ | – |
| Wardrobe: dress a photo from the catalog, pick its hairstyle and save outfits as presets; add, edit, archive and photograph its pieces and hairstyles (Settings → Wardrobe; the built-in ones: platform admin only) | ✓ | – |
| Photo setup: add your own shots, moods, outfits, hairstyles and places from a photo the AI reads (paid, counts to the AI budget), edit and remove them | ✓ | – |
| Page data: Bio (saved to Facebook) and persona in Settings › the Page; content ideas and audience notes on Home's Content plan and Audience tabs; AI suggestions for each | ✓ | – |
| Inbox: read Messenger chats and Page comments, AI reply drafts, send replies, hide or like comments, notes on people, "Read the chat" (AI fills the Chat psychology bars and suggests notes), use saved replies | ✓ | Assigned Pages only; each sent reply records who sent it; AI drafts and readings count toward the daily AI limit |
| Live comment and message counts (icons under the Page, totals in the Page switcher) | All Pages | Assigned Pages only; other Pages are never sent |
| Automation: build, try, deploy and roll back a Page's workflow; Off, Test or On (On is refused while automatic sending is locked); limits; activity log; watch it live, and see or copy a run's workflow; pause every Page | ✓ | – |
| Post automation: plan a Page's next week on a schedule (AI ideas and captions, saved as drafts), plan it now, pause it | ✓ | – |
| Automation: pause or resume the assistant on a Page, take over a chat or give it back (from the Inbox; each is logged with the person's name) | ✓ | Assigned Pages only |
| Inbox: attach a photo from Assets to a reply | ✓ | – |
| Saved replies: add, edit, order and delete (Settings → a Page) | ✓ | – |
| Inbox: subscribe a Page to Meta webhooks | ✓ | – |
| Choose which AI artwork models the picker offers (Settings → Artwork models) | ✓ | – (uses the models the owner chose) |
| Play videos already on Facebook and change their thumbnails (Content › Published; a posted movie's own page plays it too; to take a frame, the video passes through the API in 4 MB pieces; playback loads from Facebook's media servers, the only outside source `media-src` allows) | ✓ | – |
| Search Content: movies, photo and text posts, and the Page’s videos on Facebook (older ones are read from Facebook in batches) | ✓ | Only the movies they can see |
| Pin a video or Reel to the top of Content › Published (shared by everyone who can open that tab; kept in this app, nothing changes on Facebook) | ✓ | – |
| Thumbnail results (Content › Published): whether each thumbnail changed here brought more views, and put an earlier one back on Facebook. Each sync saves every listed video's running views; the replaced and new thumbnails are kept in the private bucket under `thumbnails/` | ✓ | – |
| See Home stats and movies | All Pages | Assigned Pages only |
| See contributor figures on Home (uploads by status and views per person, last 28 days) | ✓ | – |
| See AI spend and set the monthly AI budget (Settings › AI spend and budget) | ✓ | – |
| Calendar: see scheduled, posted and failed movies and photo posts, with their captions and photos | All Pages | Assigned Pages only |
| Calendar: move a scheduled photo post, start a post from a day | ✓ | – |
| Calendar: Plan a week (AI drafts up to 7 photo posts, makes their photos, schedules them) | ✓ | – |

## First deploy
1. Create the Vercel project from this folder. Add the **Neon** integration to it.
   - **Storage**: in Cloudflare, create a private R2 bucket. Add a CORS rule allowing `PUT`, `GET` and `HEAD` from every address the app is served from (the custom domain and the `vercel.app` one; add any new domain here or its uploads fail), with `Content-Type` as an allowed header and `ETag` as an exposed header (the browser needs the ETag of each uploaded part). Create an R2 API token with **Object Read & Write** on that bucket only, then set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET` in the Vercel project.
2. Link the shared variables `ANTHROPIC_GENERAL_API_KEY` and `OLLAMA_API_KEY`. Vercel AI Gateway needs no key on Vercel (it draws the thumbnails and can be the default text AI, chosen in Settings → Defaults); set `AI_GATEWAY_API_KEY` only to use it outside Vercel. A Page can also have its own key (Settings → a Page → AI Gateway key, super admin only, stored encrypted like Page tokens, checked against AI Gateway before saving); that Page's AI Gateway text, artwork and motion videos then bill to the key's team. A workspace can save its own Vercel AI Gateway, Claude and Ollama Cloud keys the same way (`PUT /api/settings/ai-keys/:provider`, super admin only; only the last 4 characters are ever returned). Order: the Page's key, the workspace's key, then for the first workspace only `AI_GATEWAY_API_KEY` and the deployment's own token. Pages without a key work as before.
3. Add `OWNER_EMAIL` (the super admin's address; there is no default), `TOKEN_ENCRYPTION_KEY`, `CRON_SECRET`, `GMAIL_USER`, `GMAIL_APP_PASSWORD` (and `APP_URL` if you use a custom domain).
4. Deploy. Tables are created automatically on the first request.
5. Pull the production env locally (`vercel env pull .env`), then preview and send the owner invite:
   - `npm run owner:invite -w server` (dry run: shows recipient and sender)
   - `npm run owner:invite -w server -- --send`

## How deploys work
- The Vercel project is linked to the GitHub repository. **A push to `main` deploys production**; that's the only automatic deploy.
- Other branches and pull requests (Dependabot's and forks' included) **don't build**: `ignoreCommand` in `vercel.json` skips any deployment whose `VERCEL_ENV` isn't `production`. This matters because the Neon variables (`DATABASE_URL` and the rest) also apply to Preview, so a preview would run against the production database and its migrations.
- To bring previews back safely, first give them their own database (the Neon integration can create a branch per preview deployment), then remove `ignoreCommand`.
- `vercel deploy --prod` from a local folder still works and ships that folder as it is, committed or not. Prefer pushing to `main`, so production always matches the repository.

## Local development
Needs Node 22.12+ and a Postgres database (a Neon dev branch works). Copy `.env.example` to `.env`, then `npm install` and `npm run dev`. App: http://127.0.0.1:5173.

## Limits to know
- Reels are uploaded to Facebook from the function's memory: up to 512 MB (a 90 s 1080p Reel is usually far smaller).
- Regular videos go in chunks; very large files may not finish within the 300 s function limit.
- Facebook allows 30 API-published Reels per Page per 24 hours.
- Reference images (a character's set; the first 4 go with each prompt) work only with models AI Gateway accepts source images for: GPT Image 2 and Nano Banana 2 (Gemini) in the default list, plus FLUX Kontext Pro and Grok Imagine if added. Other models draw from the written look alone, and the app says so. The list lives in `server/src/facebook/referenceModels.ts`.
- Photo posts go to the Page's feed at once through `/{page-id}/photos` (JPEG or PNG up to 10 MB).
- Scheduled photo posts are held by Facebook, not by this app's daily cron: each photo is uploaded with `published=false` and `temporary=true`, then one `/{page-id}/feed` post carries `scheduled_publish_time` and `unpublished_content_type=SCHEDULED`. The window is 11 minutes to 29 days ahead (`server/src/facebook/scheduleWindow.ts`). "Cancel schedule and edit" deletes the post on Facebook and restores the draft. A post moves to Posted when Facebook reports it published; the app asks when Posts, the Calendar or the post is opened and at each Page sync.
- Moving a scheduled photo post (Calendar) schedules a copy at the new time first and only then deletes the old one, because Meta documents no way to change the time of a post it already holds. If Facebook refuses, the post keeps its time. A post within 3 minutes of going out can't be moved. Movies can't be moved from the Calendar for the same reason. Calendar days use the viewer's own time zone; best times use the Page's.
- Post automation (`server/src/plan/postAutomation.ts`) runs Plan a week by itself, once a week at an hour in the Page's time zone. The same 5-minute cron (`/api/cron/automation`) starts it. It tops the next seven days up to the chosen number of photo posts, on days without a post, and leaves drafts: it makes no photos and sends nothing to Facebook. A run that fails shows on the Automation page and is not tried again until next week, because each try costs money. A time missed while it was off or paused is not made up for. Its AI cost counts for the person who last saved it.
- Inbox automation (`server/src/automation`) is **locked to Test** until `AUTOMATIC_SENDING` is `on`: a new Messenger message on a Page in Test runs the deployed workflow after the webhook answers, and the reply is saved as a draft and logged. Nothing else is written: tags, notes and quote details last for that run only. The daily limits count every run that asked the AI, held and failed ones too. Each run also keeps a JSON copy of the workflow, limits, saved replies and persona it used (`automation_runs.snapshot`), with no customer data, tokens or keys; only the super admin can read it. A Page needs its Inbox webhook set up first. A message whose run was lost (a crash or timeout) is picked up by `GET /api/cron/automation` every 5 minutes. Runs count toward AI spend. Rollback: set every Page to Off.
- **Turning automatic sending on.** While it is locked the server refuses On for every Page, and a Page marked On in the database runs nothing. Production was unlocked on 23 Dec 2026 by the owner's decision, to try it with their own account first. Whether Meta delivers messages from people with **no role on the Meta app** is still untested, so don't rely on it for customers until one has arrived in the Inbox and been answered.
  1. The clean-up in `vercel.json` (`/api/cron/automation`, every 5 minutes) needs the Vercel Pro plan (on Hobby the deployment fails) and `CRON_SECRET`, and wakes the database each time. It answers messages the webhook missed in the last 15 minutes and hands older ones to a person.
  2. Set `AUTOMATIC_SENDING=on` in Vercel and redeploy. Each Page still starts Off, and the super admin turns it On.
  - On, the assistant sends as a normal `RESPONSE` inside the 24 hours, never with a message tag. "Seen" and "typing…" are capabilities of each Agent in the workflow; an Agent saved before that follows what the Page's old switches said. Each reply carries its run's id as `metadata`, so its echo isn't taken for a person's reply. A reply is sent at most once: when Facebook doesn't confirm it, the chat goes to a person. A blank, a failed AI or a refused reply does too. Three refused replies in a row pause the Page.
  - To stop everything: Pause all in Automation, or `AUTOMATIC_SENDING=off` and redeploy.
- Motion videos: one JPEG or PNG picture (WebP pictures can't be picked), a clip of at least 3 seconds (MP4 or MOV, up to 500 MB) of which the person keeps 3 to 15 seconds (10 when the pose follows the picture). The browser cuts the kept part with Mediabunny before upload (Chrome, Edge, Safari 17+), so Kling only gets and bills that part; the uploaded clip is at most 100 MB, 340 to 3850 pixels a side. Kling charges per second of output, $0.126 at Standard 720p (Dec 2026; the app reads the current rate from AI Gateway's model list). AI Gateway needs at least $10 of credit. Spending counts against the monthly limit in Settings (default $20); the estimate counts until a reported cost arrives. Stop only stops waiting: there is no cancel for these jobs, so Kling may still charge. Clips are deleted 7 days after their attempt ends; unsaved results after 30 days.
- Plan a week: one post a day, only on days without a scheduled or planned post, within Facebook's scheduling window, at the Page's best times in the browser's time zone. Ideas are ordinary drafts, saved together once the AI answers, so Stop or an error saves nothing. The AI sees the 40 nearest photo posts (drafts included): an idea never repeats, an outfit or place may only on the same day or the day next to it, or after 7 days. An answer that repeats is asked for once more, which adds to the cost; an idea with a repeated title is then left out, so a plan can hold fewer posts than asked. Cost estimates are averages of what this app already paid and are left out until there is a paid request to average.
- AI spend counts requests made in this app only, in calendar months of the workspace time zone. A request whose provider reports no cost is listed and counts as $0 (requests sent straight to Anthropic report tokens, not a price). Ollama is free, so it is neither counted nor paused.
- The AI budget (Settings → Workspace) covers all Pages and is off until set. "Pause AI features" refuses new captions, ideas, images and Motion videos once the month's spend reaches it; work already running finishes, so the total can end slightly over. The Motion monthly limit still applies on its own.
- Rotating `TOKEN_ENCRYPTION_KEY` makes stored Page tokens unreadable; paste them again afterwards.
