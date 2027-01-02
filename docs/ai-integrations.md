# AI integrations: the MCP server

Lets an AI app (ChatGPT, Claude) work with the Pages a super admin chose. It is a remote MCP server at `https://<your address>/api/mcp`, inside the same API: same accounts, same Page tokens, same drafts, uploads and publishing code. Facebook and Google tokens stay on the server.

## How it fits together
| Part | File |
|---|---|
| Tools, their permission and Facebook's limits, in one list | `server/src/aiApps/catalog.ts` |
| Which AI apps may ask to connect | `server/src/aiApps/clients.ts` |
| Sign-in (OAuth 2.1, PKCE), tokens, revoking | `server/src/aiApps/connections.ts` |
| Tool definitions and the checks on every call | `server/src/aiApps/server.ts` |
| Approvals, activity log, never posting twice | `server/src/aiApps/actions.ts` |
| Carrying out what was approved | `server/src/aiApps/perform.ts` |
| Reading from Facebook | `server/src/aiApps/facebook.ts` |
| Messenger: reading chats, replies that wait | `server/src/aiApps/messages.ts` |
| YouTube: what each tool checks, asks and does, on top of `server/src/youtube` | `server/src/aiApps/youtube.ts` |
| Instagram: the same, on top of `server/src/instagram` | `server/src/aiApps/instagram.ts` |
| How a Page and a channel look: old beside new, and what changes it | `server/src/aiApps/branding.ts`, on top of `server/src/facebook/branding.ts` and `server/src/youtube/branding.ts` |
| Large videos and images by signed link | `server/src/aiApps/uploads.ts` |
| The question in the chat | `server/src/aiApps/question.ts` |
| The approval card in the chat | `server/src/aiApps/card.ts` (what it shows, its code), `cardHtml.ts` (the page) |
| Files from an AI app | `server/src/aiApps/media.ts`, `safeFetch.ts` |
| Public addresses (discovery, tokens, MCP) | `server/src/routes/mcp.ts` |
| Settings and consent | `server/src/routes/aiConnections.ts` |
| Its screens | `web/src/views/ConnectAiView.vue` (consent), `web/src/components/settings/Ai*.vue` (Settings › AI integrations) |

Nothing in it is specific to ChatGPT except two pieces of metadata other apps ignore (`openai/fileParams`, `mcp/www_authenticate`).

## Publishing takes two steps
1. The app calls, for example, `publish_photo`. The picture is fetched and stored, the request is written down as **waiting**, and an `approval_id` comes back. Nothing reaches Facebook.
2. After the person says yes, the app calls `confirm_action`. What runs is what was written down in step 1, not anything sent later. A movie that was changed, moved or posted in between is refused.

With "Only in Page Manager", step 2 is a button in the app instead. Deleting a post, a YouTube video or an Instagram post always is, with one exception the person switches on per app: a list of scheduled posts (see "Several scheduled posts to delete").

The link an app hands over opens that one request: `/approve/<id>`.

**What approval in the chat rests on:** the server can't see the conversation. It relies on the AI app to ask, and on ChatGPT's own confirmation for tools marked as changing things. To not depend on that, choose "Only in Page Manager".

**Never twice.** Only one caller can move a request from waiting to running, and it never goes back. Repeating a request, also from another AI app, returns the first one's result for 24 hours unless `allow_duplicate` is set. If Facebook, YouTube or Instagram gives no clear answer the request ends as **unknown** and is never retried.

## Several videos at once

`publish_videos` prepares up to 20 videos or Reels in one call, each from a movie in Uploads, for one Page or several, now or at its own time, with `youtube` or `instagram` where wanted. The person sees **one list** and says yes once: on the card in the chat, in the chat before `confirm_videos`, or in Page Manager at `/approve/list/<id>` (the only place when the connection keeps approvals there). The design is Figma board 109.

- **Each video stays a request of its own** in `ai_actions` (`group_id`, `group_at`), so the log, the guard against posting twice and the work are the ones a single video has. `ai_groups` only says which belong together, whether a yes is in force (`approved_at`), and who is sending (`busy_until`).
- **One yes covers exactly the rows shown.** A video can be left out on the card before the yes. Asking again with a changed list makes a new list; the old card stops working.
- **A video that can't be posted doesn't stop the list.** It shows with its reason and the others still wait. One that is already out, or may be, is never sent again from a list.
- **They go out one after the other** (`runGroup` in `server/src/aiApps/groups.ts`), in the function that got the yes, for about four minutes; a look from the card, `get_videos_status` or the upkeep job (`settleGroups`, every few minutes) carries on where it stopped. So a long list keeps going with the chat closed, a few videos at a time.
- **Stop the rest** ends the yes. The video going out at that moment still finishes, and nothing posted is deleted. The rest goes out only if the person says so again.
- **Try again** sends only what failed for certain, as a new request in the same place of the list. One whose result is unknown is never tried again from here.
- Each video counts toward the 120 requests an hour. Replies and changes to posts that are already up are never part of a list. Deleting has a list of its own, below.

Page Manager's side is `/api/ai-groups/:id` with `approve` (takes `leaveOut`), `decline`, `stop` and `retry`, super admin only like the rest.

## Several scheduled posts to delete

`delete_scheduled_posts` prepares deleting up to 20 posts that are scheduled and not out yet, in one call (Figma board 109, section F). It is the same list as for videos (`ai_groups`, with `delete_post` requests in it) and the same card, with its button in the danger colour.

- **Only the person's press deletes.** There is no tool that confirms it: `confirm_videos` and `confirm_action` leave such a list alone, and the card's button needs the code the AI never sees. A yes in the chat deletes nothing.
- **Off for every app at first.** Settings › AI integrations › an app › "Delete scheduled posts from the chat" (`ai_connections.deletes_in`) turns the card's button on, and only for an app whose card passed its test (`card_state`). Until then the card gives one link to `/approve/list/<id>` in Page Manager. A failed card test switches it off again.
- **Scheduled posts only.** Facebook has to say in so many words that a post isn't published (`is_published` or, for a video, `published` is false; `waitingOn` in `server/src/aiApps/facebook.ts`). It is asked when the list is prepared and again just before each delete, so a post that went out meanwhile is left alone and shows as "Not deleted". A post that is up still goes through `delete_post`, approved in Page Manager.
- A row can be left out, the rest can be stopped, and what failed for certain can be tried again, as with videos. Deleting can't be undone, and the card says so.
- `get_delete_status` shows where the list stands.
- Not checked against the real Facebook yet: that `published` and `scheduled_publish_time` are answered for a scheduled Reel's video id the way they are for a scheduled post.

## Messages
Off until the super admin turns on **Read messages** (`list_chats`, `read_chat`) and **Reply to messages** (`send_message`) for that app. What the app reads goes to its maker (OpenAI, Anthropic): names, text and times. Photos appear only as "Photo"; notes, AI insights and comments are not included.

- **Every reply is sent by a person's own choice**: in Page Manager, by answering the app's question, or on the card (both below). A yes typed in the chat never sends one, whatever "Where you approve posts" says. Strangers write these chats, and one could try to talk the app into sending something.
- One reply, to someone who wrote in the last 24 hours, text only. Never with Facebook's `HUMAN_AGENT` tag, which is for replies a person writes.
- The person opens the chat before sending. The button sends along the newest message on the screen: if a newer one has arrived, nothing goes out until it was shown.
- The activity log says who was read or answered, not what was said. A reply's text is deleted once it is sent, declined or has run out.
- "Edit in Inbox" turns the reply into the chat's draft and drops the request.
- Turning either permission off, or taking the Page away, also drops replies that wait.

## The question in the chat
With "Where you send replies" on "In the chat too" (off for every app until the super admin chooses it), `send_message` has the app itself ask: the newest messages and the reply. The app's own Accept sends it, Deny doesn't. This is [MCP elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation), protocol 2026-07-28. Claude documents it for chat on the web, desktop and mobile. ChatGPT's documentation doesn't mention it, but it worked there on 2026-12-25. An app that can't ask gets the card or the link.

- We ask only when that very call says the app can. The log line `mcp` has `asks` for each tool call.
- The answer comes back beside the tool call, not in the arguments the AI writes. It counts only with the question's single-use code (stored as a hash), for the same connection, chat and text.
- A closed or unanswered question sends nothing and the reply keeps waiting. If a newer message has arrived, it is shown in a new question first. Messages are never cut: what doesn't fit in 4,000 characters gets the link.
- An Accept that comes back within 1.5 seconds sends nothing: an app may accept a question without fields by itself. It is asked again with a choice between Send it and Don't send.
- What this rests on: the app showing the question to the person and not answering it itself. We can't see that from here. To not depend on it, leave replies on "Only in Page Manager".

## The card in the chat
Apps that support [MCP Apps](https://modelcontextprotocol.io) (Claude, ChatGPT) can show what waits on a card with buttons. The page is `ui://page-manager/card-v3.html`; it loads nothing except the pictures that wait, through links to one file each that last an hour.

- **Posts**: the card follows "Where you approve posts". Deleting a single post has no card; a list of scheduled posts has one once the person switched it on.
- **Replies**: only with "Where you send replies" on "In the chat too" and after a passed card test. An app that can ask shows its question instead.

**What stops the AI from pressing the button:** a code. It is random, stored as a hash, belongs to one request, and changes with every press. It travels only in the tool result's `_meta`, which an app gives to the card and not to its AI. The tools the card calls (`card_answer`, `press_test_card`) are also marked `visibility: ["app"]`, and without the code they do nothing.

**What that rests on:** the app keeping `_meta` from its AI. ChatGPT documents that; Claude doesn't. So the card has no buttons for replies before a test:
1. Ask the app: "Test the Page Manager card". A harmless card appears, with a code of the same kind.
2. Press its button, and tell the app you pressed it.
3. The app's AI is asked whether it can see a code. If it can, the test fails and replies stay in Page Manager, also if they were allowed before.

A first pass also puts replies back to "Only in Page Manager": the app reports on itself, so the card may send only after the super admin chose "In the chat too" with the test passed.

The test shows that the card works in that app, and catches an app that openly shows the code to its AI. It relies on the AI answering truthfully, so it is a check and not proof. To not depend on it, leave replies on "Only in Page Manager".

After the page changes, give it a new address (`card-v3`): apps keep a copy, so earlier addresses still answer (`OLD_CARD_URIS`). An app that was connected before the card existed has to refresh its tool list, or connect again.

## Permissions
`pages:read` (always), `pages:publish`, `pages:manage`, `messages:read`, `messages:send` (needs `messages:read`), `pages:delete`, `youtube:read`, and `youtube:publish`, `youtube:manage`, `youtube:delete` (which need `youtube:read`), `instagram:read`, and `instagram:publish`, `instagram:manage`, `instagram:delete` (which need `instagram:read`). YouTube's and Instagram's are never ticked beforehand, are offered only where each is switched on, and an app connected earlier has none of them until they are turned on. Each call checks: the token, the connection isn't revoked, the person is still an active super admin, the workspace isn't suspended, the permission, the tool's own switch, and the Page. Tokens are stored as hashes; access lasts 1 hour, refresh 60 days and changes on each use. A code or an old refresh token used twice ends the connection.

Limits per connection: 120 calls a minute, 120 prepared requests an hour, 60 uploaded files an hour (a video with its thumbnail counts once; up to 20 files a call). They are sized for a batch of some twenty videos for several Pages, and still stop an app that runs away. A refusal says in how many minutes there is room again, and the instructions tell the app the numbers, so it waits instead of calling again.

## YouTube
The tools call the same functions as the app's own screens, so the channel, its access, the daily quota and the 10 uploads a day are checked in one place. Connecting a channel, and its defaults and automatic sync, stay in Settings.

| Permission | Tools |
|---|---|
| Read YouTube | `youtube_get_channel`, `youtube_list_videos`, `youtube_get_video`, `youtube_get_analytics`, `youtube_get_comments`, `youtube_get_upload_status`, `youtube_get_channel_settings` |
| Publish to YouTube | `youtube_publish_video`, `youtube_retry_upload`, `youtube_cancel_upload` |
| Manage YouTube | `youtube_update_video`, `youtube_set_thumbnail`, `youtube_reply_to_comment`, `youtube_update_channel`, `youtube_set_banner` |
| Delete from YouTube | `youtube_delete_video`, approved in Page Manager only |

- **`youtube_publish_video`** with `video_id` sends a video that is on the Page, from the original while it is kept or else Facebook's copy. With `upload_id` it sends a movie from Uploads to **YouTube only**. That movie stays in Uploads and can still be posted on Facebook. What was approved is one file: replaced before its turn, it isn't sent. `thumbnail`, `thumbnail_url` or `thumbnail_id` gives it a thumbnail in the same request, so one yes covers both, also with a set time. It needs no managing permission. The picture belongs to the upload (`youtube_uploads.thumb_path`), the movie keeps its own, and it is deleted once the upload is over.
- **No daily limit on YouTube uploads** (`ai_connections.no_daily_cap`) is off unless the person ticks it, when connecting or in Settings, and goes with the permission to publish to YouTube. What that app sends then skips the workspace's 10 a day (`youtube_uploads.uncapped`) and doesn't use them up. Read at the yes, so taking it back counts at once. Google's 100 a day for the whole app stay, shared by all workspaces, and so do YouTube's own limits for a channel. Facebook's and Instagram's limits are theirs and can't be lifted here.
- **Thumbnails over 2 MB** are refused before the yes whenever the video goes to YouTube, because YouTube wouldn't take them. When it is the movie's own, the request says that YouTube will pick a frame. For Instagram the same goes for anything but a JPEG up to 8 MB. One JPEG up to 2 MB suits all three platforms.
- **`publish_video` and `publish_reel`** take `thumbnail` and `youtube`. `youtube` needs both permissions, checked again at the yes. "Made for kids" and "realistic AI content" have no default: the person answers them.
- **`youtube_update_video`** changes only what was approved. The rest is read again just before, so an edit made meanwhile stays.
- What YouTube told us (titles, comments) is kept only while a request waits, because YouTube limits how long it may be stored.
- The channel must have given the wider access (`YOUTUBE_ACCESS=full`) for changes, comments and analytics.

## Instagram
Same rule as YouTube: the tools call the functions the app's own screens use. Connecting and disconnecting an account stay in Settings.

| Permission | Tools |
|---|---|
| Read Instagram | `instagram_get_account`, `instagram_check_account`, `instagram_list_posts`, `instagram_get_post`, `instagram_get_comments`, `instagram_get_upload_status`, `instagram_list_scheduled` |
| Publish to Instagram | `instagram_publish_reel`, `instagram_publish_upload`, `instagram_publish_photo`, `instagram_change_scheduled`, `instagram_retry_post`, `instagram_cancel_post`, `instagram_write_caption` |
| Manage Instagram | `instagram_reply_to_comment`, `instagram_hide_comment`, `instagram_set_comments`, `instagram_update_settings` |
| Delete from Instagram | `instagram_delete_post`, approved in Page Manager only |

- **`instagram_publish_reel`** sends a video that is on the Page, now or at a set time: the original while it is kept, else Facebook's compressed copy. `upload_id` works once that movie was posted on Facebook. It takes a JPEG cover of its own.
- **`instagram_publish_upload`** sends a movie from Uploads to Instagram only, now or at a set time (`server/src/instagram/alone.ts`). The movie stays in Uploads and can go to Facebook later. When its file changes after the yes, nothing is sent; its cover is a copy of the thumbnail that was approved. Such a Reel shows in `instagram_get_upload_status` and `instagram_list_scheduled`, and once it is up in Content › Published › Instagram; the calendar and the movie's page don't show it yet.
- **`instagram_publish_photo`** posts 1 to 10 photos on Instagram only, right away: JPEG, up to 8 MB, 4:5 to 1.91:1, all checked before the approval. Several become one album, which Instagram crops to the shape of the first; the approval says so. `alt_texts` gives each photo its own. Status, retry and stop take its `photo_post_id`.
- **`publish_video` and `publish_reel`** take `instagram` beside `youtube`. One yes covers every place, and each place's own permission and tool switch is checked again at that yes.
- **The AI answer has no default.** `ai_generated` is required on every post; the account's own default is never used for it.
- **The yes is for one account.** With another one connected since, nothing happens.
- **`instagram_write_caption`** only returns a draft, with the model and its cost. It counts against the AI budget and needs no approval, because nothing uses it.
- **`instagram_change_scheduled` and `instagram_update_settings`** show old beside new. The settings are refused when they were changed meanwhile.
- **`instagram_cancel_post`** also works while the account can't be reached or Instagram is switched off.
- **A missing permission is named** before anything is prepared. The person grants it to Page Manager's app on Facebook and checks again; the Page needs a new token only when Facebook refuses the one it has. `instagram_check_account` lists all of them.
- **Never twice:** a video goes to Instagram once. The same photos with the same words within 24 hours return the first result, unless `allow_duplicate` is set. When a change gets no answer, or a fault of Instagram's own, the request ends as unknown and is not repeated.
- Captions, comments and names from Instagram are kept only while a request waits.
- **Not possible through the API:** the account's picture, name, username, bio and website, and a caption after posting. The tools say so and return the link.

| Facebook permission on the Page token | For |
|---|---|
| `instagram_basic`, `pages_read_engagement` | Reading the account |
| `instagram_content_publish` | Posting, today's count |
| `instagram_manage_insights` | Views, reach, saves, watch time |
| `instagram_manage_comments` | Comments: read, reply, hide, on or off |
| `instagram_manage_contents` | Deleting posts |

## How a Page and a channel look
| Tool | Permission | Changes | The Page token needs |
|---|---|---|---|
| `get_page_branding` | Read | – | |
| `update_page_picture` | Manage | Profile picture | |
| `update_page_cover` | Manage | Cover photo | `pages_manage_metadata`, `business_management` |
| `update_page_details` | Manage | About, description, website | `pages_manage_metadata` |
| `youtube_get_channel_settings` | Read YouTube | – | |
| `youtube_update_channel` | Manage YouTube | Description, keywords, country, language | |
| `youtube_set_banner` | Manage YouTube | Banner: 16:9, at least 2048 x 1152, up to 6 MB | |

- **Old beside new.** Preparing a change reads what is there now. Words travel as `input.changes`; the old picture is copied beside the new one (`input.before_at`). The card, the approval in Page Manager and the tool's own answer show both. Both are dropped once the request is answered. If the old picture can't be loaded, the request says so.
- **A missing permission is named** before anything is prepared, with how to fix it: a new Page token in Settings. `check_page_permissions` lists it too, for apps that may manage. When Facebook won't say what the token has, its refusal names the likely ones.
- **YouTube clears every channel setting left out of a change.** So all of them are read again just before and sent back with the change, and a change made meanwhile stays. The change is for the channel that was approved: with another one connected since, nothing happens. YouTube also sets a language when there is none, so the request shows that as a change.
- **The cover** goes up as an unpublished photo first, then becomes the cover. Refused, that photo is deleted again.
- **After a change it is read back.** What doesn't show yet is said in the result, not called done.
- **Not possible through the APIs:** a Page's name and username; a channel's name, handle and picture. The two read tools return the link to where a person can change them.

## Files
ChatGPT passes a file as a temporary link (`openai/fileParams`). The server downloads it at once: https only, public addresses only (checked when connecting, against DNS tricks), up to 3 redirects, type read from the bytes. JPEG or PNG up to 10 MB; MP4 up to 100 MB. Kept in the private bucket under `ai-media/`, deleted once posted or declined, or after 24 hours. A video becomes a movie in Uploads when it is approved: its copy goes once Facebook has it, and stays there to retry or delete if the post failed. For larger videos, upload in Page Manager and use `list_uploads` with `upload_id`, or:

1. `start_upload` returns a signed link for one PUT, good for 6 hours: an MP4 up to 4.9 GB, or with `file_type` `jpeg` or `png` an image up to 10 MB. A video can name its `thumbnail`, which gets a link of its own in the same answer. `files` takes up to 20 files in one call; all of them fit under the hourly limit or none is started.
2. The app sends the files there itself. An app that can't send files can't use this.
3. `finish_upload` checks the size, type and first bytes, makes the movie in Uploads and returns its `upload_id`. An image becomes no movie: it gets an `image_id`. Nothing is published. `transfer_ids` finishes several in one call and answers for each; one that failed doesn't stop the others.

**A video and its thumbnail travel together.** On 2027-01-01 an app sent 15 videos and their thumbnails as 30 separate files, ran into the hourly limit, published the videos without thumbnails and then asked for each thumbnail in a request of its own. So the thumbnail is now part of the video's upload: `finish_upload` makes no movie until the picture has arrived and is a JPEG or PNG, then puts a copy of it on the movie (in the movie's own folder, with the type read from the bytes, so the link can't swap it afterwards). `publish_video`, `publish_reel`, `youtube_publish_video` and `instagram_publish_upload` use the movie's thumbnail by themselves, and the card shows it.

Images are for apps that can't pass a file from the conversation, such as Claude Code. `publish_photo` and `schedule_post` take `image_ids`; `publish_video`, `publish_reel` and `youtube_publish_video` take `thumbnail_id`; `instagram_publish_photo` takes `image_ids` (JPEG); `instagram_publish_reel` and `instagram_publish_upload` take `cover_id`; `update_video_thumbnail`, `youtube_set_thumbnail`, `youtube_set_banner`, `update_page_picture` and `update_page_cover` take `image_id`. An image works for 23 hours, for every Page of the connection it was sent for. Each request gets its own copy when it is prepared, because the link still works then: what the person approves can't be swapped, and one image can serve several requests. Thumbnails belong to managing, so an app that may only manage can send images, but no videos.

`finish_upload` can be called again with the same `transfer_id`; one file never becomes two movies. On 2026-12-28 Claude showed an empty error for it, and that call had never reached Vercel: neither its request log nor ours has it. If storage or the database doesn't answer, the tool says so and says to call again.

A file nobody finished, and every image, is deleted after a day.

## What Facebook doesn't allow
- **Who sent Stars**: no documented API. `get_star_senders` says so.
- **Who reacted**: totals by type only.
- **Editing posts**: only ones this app published.
- **Names on comments**: some are withheld.
- **A Page's name and username**: only on Facebook.
- **Instagram's profile, and a caption after posting**: only on Instagram.

## Setup
No new variable is required. `APP_URL` must be the public address (it is the sign-in server's identity). Optional: `AI_CLIENT_HOSTS`, the hosts of AI apps that may connect (default `chatgpt.com,claude.ai`).

Facebook permissions on each Page token: `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, `pages_manage_posts`, `pages_manage_engagement`, `read_insights`; for messages also `pages_messaging`; for the cover and details `pages_manage_metadata`, and for the cover `business_management`. A Page whose token lacks one needs a new token in Settings.

One migration adds five tables (`ai_connections`, `ai_auth_codes`, `ai_tokens`, `ai_actions`, `ai_media`) and changes none.

A second migration (`aiCards.ts`) adds four columns to `ai_connections` and one to `ai_actions`. A third (`youtubeAlone.ts`) adds `youtube_uploads.alone` and the table `ai_uploads`; a later one lets that table hold images, and `aiUploadThumbnail.ts` adds the three columns for a thumbnail sent with a video. `instagramCover.ts` adds `instagram_posts.cover_path`; `instagramAlone.ts` adds `alone` and `photos` there.

To switch it off: revoke every connection, or set `AI_CLIENT_HOSTS` to a host that doesn't exist to stop new ones.
