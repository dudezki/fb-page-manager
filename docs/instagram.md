# Instagram twin

A Page can be linked to the Instagram professional account that is connected to it on Facebook: one Page, one account. Page Manager finds the account, links it after a yes, shows its name, picture, followers and today's post count, and can send a movie there as a Reel along with its Facebook post, or later. It is off until the server is switched on, and then open only to the workspaces named.

## Setting it up
1. The Instagram account must be Professional (Business or Creator) and linked to the Page on Facebook (the Page's settings › Linked accounts).
2. The person whose token connected the Page must have granted the app `instagram_basic` and `pages_read_engagement` (to read the account) and `instagram_content_publish` (to post, and to see today's post count). Permissions follow the person's grant, not the stored token: after granting a missing one, press **Check again**. On 2026-12-27 a stored Page token gained them without being replaced. Only a token Facebook refuses needs replacing, in Settings › Connect a Page.
3. Set these, then redeploy. While one is missing, Instagram stays closed.
   - `PRIVACY_URL`, `TERMS_URL`: this app's own pages, as https addresses (the same ones YouTube uses). They must name Instagram before it is switched on.
   - `INSTAGRAM_WORKSPACES`: ids of the workspaces that may use it, separated by commas, or `all`. Empty means none.
   - `INSTAGRAM_SYNC=on`

There is no second sign-in and no second secret: every read uses the Page's own token, in the request header. While the Meta app is unpublished, this works for accounts of people with a role on that app; others need Meta's App Review and Business Verification.

To stop one workspace, take it off `INSTAGRAM_WORKSPACES`; to stop everything, set `INSTAGRAM_SYNC=off`. Then redeploy. Nothing more is read or posted; what waits is held, stopping a post and disconnecting still work, and rows for accounts out of reach are still deleted on time.

## Connecting
Settings › a Page › Instagram, super admin only, on a tablet or larger screen. Opening the section asks Facebook which account the Page has (`GET /{page}?fields=instagram_business_account{…}`) and stores nothing. The account is shown by name and linked only after **Connect account**; the server then asks Facebook again and links only the account it names, so an id from anywhere else links nothing. An account can be linked to one Page.

What the section says for each answer:

| Facebook's answer | Shown |
|---|---|
| An account | The account and **Connect account** |
| The Page, with no account | The steps to link one, and that a missing `instagram_basic` looks the same |
| A missing permission | Which permissions to grant, **Check again**, and a link to reconnect the Page |
| The token is refused, or the Page has none | **Reconnect the Page** |
| Anything else, or no answer | Facebook's reason and **Try again** |

Routes, super admin only (`server/src/routes/instagram.ts`, `server/src/instagram/account.ts`): `GET /api/pages/:id/instagram` (what is stored), `POST …/instagram/check` (asks Facebook; 30 an hour a person), `POST …/instagram/connect`, `DELETE …/instagram`. `GET /api/pages` adds each Page's account for the Page menu; contributors are never sent it.

## Posting a movie as a Reel
A movie's page shows **Instagram** under "Post to" in its Words (Figma 107), for the super admin of a Page with a linked account. It takes the movie's caption and hashtags; "Own words" gives it a caption of its own, and "Use the shared caption" goes back and deletes what AI wrote for it. It is off for every movie, unless automatic sync is on (below). Switched on, it has its own caption (starting from the Facebook one, 2,200 characters, 30 hashtags and 20 mentions at most) and asks "Made or changed with AI?", which has no default. A movie Instagram can't take (under 3 seconds, over 15 minutes or over 300 MB) shows the reason instead of the switch. The confirmation names every place, and the server takes only the account that was on screen.

After that the 5-minute job (`/api/cron/instagram`, `server/src/instagram/post.ts`) does the rest:

1. It waits until Facebook has the movie, and for a scheduled one until its time. Facebook schedules its own post; Instagram can't, so Page Manager posts it then, within about 5 minutes.
2. It asks for today's count. When the limit is used, it waits and asks again every hour.
3. It makes a container (`POST /{account}/media`, `REELS`, resumable), with the movie's thumbnail as cover through a signed link that lasts an hour. Instagram takes JPEG covers up to 8 MB; for any other it picks a frame, and the movie's page says so.
4. It sends the file to `rupload.facebook.com`, waits until Instagram has prepared it, publishes it, and keeps the link. The same round waits for that, asking after 30 seconds and then a minute later, as long as its 200 seconds allow; only a slower one is left for the next round.

Each step is saved before the next one (`instagram_posts`). Before publishing, a cut-off send starts over with a new container, up to 8 times. From the moment Instagram is asked to publish, the job only asks how it stands and never publishes again, so a lost answer can't post twice.

The movie's page shows how it stands, with at most one of: **View on Instagram**, **Try again** (a problem that may pass) or **Stop Instagram post** (until it is being published). While the file is on its way, both show a percentage: the bytes this app has read (first half) and sent on (second half), saved every 1.5 seconds in `instagram_posts.progress`. Instagram gives no percentage for its own preparing, so that step only says so. When a send fails, the movie's page and the progress ring show Instagram's reason and about when it is tried again: after 5 minutes, then longer each time, up to 2 hours, 8 tries in all. It stops sooner, with **Try again**, when Instagram twice calls the upload not retriable (Meta doesn't document how far that can be trusted, hence the second try), and at once when Instagram names a format it can't read. One answer isn't believed: for longer videos the upload host often says `ProcessingFailedError` ("Request processing failed") after about 35 seconds although it has the file. The app then asks the container, publishes once it is ready, and gives up after about two hours. The log line `instagram_post_problem` holds Instagram's words as `said`. When the token is refused or a permission is missing, the post is held and the Page must be reconnected; it goes on by itself once the account answers. Posting a scheduled movie early on Facebook sends the Reel then too. Cancelling the Facebook post before its time doesn't cancel the Reel: stop it on the movie's page. A post removed from Facebook before the Reel was sent is not sent.

The Instagram caption and cover can't be changed after posting. A Reel can be deleted in Content › Published › Instagram (below). An AI app a super admin allowed to publish to Instagram can also prepare a Reel, together with a Facebook post or for a video that is on the Page; see `docs/ai-integrations.md`.

Routes, super admin only: `POST /api/batches/:id/publish` takes `instagram: { accountId, caption, aiGenerated }`; `GET /api/batches/:id/instagram`, `POST …/instagram/retry`, `DELETE …/instagram`.

## Posting a video later
A video that is already on Facebook, posted from here or not, can be sent to Instagram afterwards: **Post to Instagram** on the movie's page, or in a video's actions in Content › Published. One video at a time, each with its own yes, once per video. `server/src/instagram/later.ts` checks it and writes the yes down; the 5-minute job sends it like any other.

The file is, in this order:

1. The original, while it is kept. On a Page with a linked account, a movie Instagram can take keeps its original for 7 days after going live, as with YouTube.
2. Facebook's copy, which is already compressed, or the original uploaded again for this alone (`instagram/<page>/` in R2, 300 MB at most). The person picks; when Facebook gives no file, only the upload is left.

The cover is the movie's own thumbnail, or Facebook's current one when it was changed there since or the video wasn't posted from here. When Facebook gives none, Instagram picks a frame and the video says so. Through an AI app a cover of its own can be sent along (`instagram_posts.cover_path`, JPEG up to 8 MB); its file is listed in `instagram_files` and goes with the same clean-up as an original sent for Instagram alone.

A video Instagram can't take shows why instead of the button. For one not posted from here, the server asks Facebook for its length and whether it is this Page's before writing anything down. In Published it isn't offered when its length doesn't fit. One that ended without a Reel can be sent afresh; one that may be up can't, so it is never posted twice.

There is no percentage while it uploads: the file goes to Instagram in a single request. The Instagram ring at the top right (`SendingRing.vue`, also YouTube's) turns while a Reel is on its way from any Page, and lists what just ended for 15 minutes to a tab that was watching. `GET /api/instagram/uploads`, super admin only, feeds it; one that waits for its time, the daily limit or a reconnect isn't in it.

### At a chosen time
"Post to Instagram" asks **When to post**: now, or at a time from 11 minutes to 29 days ahead (`server/src/instagram/schedule.ts`, `WhenToPost.vue`). The suggested times come from the Page's Facebook posts and say so. Instagram can't schedule, so Page Manager sends it when the time comes, usually within 10 minutes.

Until it starts uploading, its caption, AI answer and time can be changed, it can be sent now, or it can be cancelled; the Facebook post is never touched. It waits on the movie's page, in Content › Scheduled and on the Calendar, where it can be dragged to another day. A video that wasn't posted from here has no page, so its row opens it over the list.

Facebook's copy is fetched only when the time comes. If the video is gone from Facebook by then, nothing is posted and its page asks for the original instead. An original that was uploaded waits in private storage until then. A refused token or a used-up daily limit holds the post and says so; it is given up 7 days after its time.

Routes, super admin only: `GET /api/pages/:id/instagram/scheduled`, `GET /api/pages/:id/instagram/times`, `POST /api/pages/:id/videos/:videoId/instagram` with `publishAt`, `PUT` on the same path to change it (`publishAt: null` sends it now). `GET /api/calendar` adds these posts for the super admin only.

### A caption by AI
**Write for Instagram**, in "Post to Instagram" and under a movie's Instagram row once it has its own words, asks the Page's own text model for a caption (`server/src/instagram/captions.ts`, `captionPrompt.ts`; `InstagramCaption.vue`, `useInstagramWords.ts`). It writes only when pressed, never by itself, also with automatic sync. It reads the title, the uploader's description, the Facebook caption, the length, and the Page's identity and caption rules; it never sees the video. The answer comes back inside Instagram's limits, with at most three hashtags, and is shown against the caption in the form: nothing is replaced until **Keep**, and posting waits for Keep or Undo. The kept version stays with the video, so opening it again costs nothing. It never answers "Made or changed with AI?" and posts nothing. Each try names its model and cost and counts toward the AI budget; a stopped one may still be charged by the provider.

Routes, super admin only, 60 an hour per person: `GET` and `POST /api/pages/:id/instagram/caption`, `POST …/caption/keep`.

Routes, super admin only: `GET /api/pages/:id/instagram/copies` (which videos went, or are on their way), and under `/api/pages/:id/videos/:videoId/instagram`: `GET`, `POST`, `DELETE`, `POST /retry`, `GET /facebook-file`, `POST /file`, `/file/complete`, `/file/drop`.

## On Instagram alone
Only through an AI app a super admin allowed to publish to Instagram, with its own yes each time (`docs/ai-integrations.md`, `server/src/instagram/alone.ts`). The same job sends it; `instagram_posts.alone` marks it, and it doesn't wait for Facebook.

- **A movie from Uploads** as a Reel, now or at a set time. It must not be on Facebook or on its way there. It stays in Uploads; posting it on Facebook later leaves the Reel alone, and "Also post to Instagram" is refused for it.
  - While it waits it shows in Content › Scheduled ("Instagram only"), on the Calendar and on its movie's page, where a super admin can change it, post it now or cancel it. It is scheduled only through an AI app. Cancelling works without that app and while the Page needs to be reconnected; the movie and its file stay.
  - It carries the video that was approved. Another video for the movie ends it at once, unless Instagram is already publishing it, and deleting the movie takes it along. Both questions say so first.
  - Routes, super admin only: `PUT /api/batches/:id/instagram` changes its words or time (`publishAt: null` sends it now); `GET`, `DELETE` and `POST …/retry` are those of any movie.
- **Photos**, right away. Instagram takes no direct upload for them, so it fetches each through a signed link that lasts an hour. One photo is one container. Several are a container each and one `CAROUSEL` over them, which carries the caption and the AI label. When a round is cut off before the publish request, it starts over with new containers; from that request on it only asks, as for a Reel.

## Automatic sync
In Settings › a Page › Instagram. The person first answers "Are your movies made or changed with AI?", then turns it on in a dialog that says what will happen. From then on **Instagram** starts on for each new movie, with that answer filled in. It posts nothing by itself: every post still has its own confirmation, and the server sends only what that request names.

Changing the answer while it is on asks for a new yes. Who agreed, when and to what is kept in `auto_consent`. Linking a different account clears the answer and turns it off. `PUT /api/pages/:id/instagram` saves both.

## The account's posts
Content › Published › Instagram, for the super admin of a Page with a linked account (`?on=instagram`): every Reel and photo on the account, posted from here or not, with views, likes and comments. Stories aren't listed. `server/src/instagram/library.ts` reads them from Instagram each time, 24 a page, and stores nothing.

A post opens in a drawer with its reach, saves and, for a Reel, average watch time. There its comments can be turned on or off, at once, and it can be deleted from Instagram for good after one question. Neither touches Facebook. The server first checks that the post is on this Page's own account. Deleting also removes the app's own note of the copy (`instagram_posts`), so the video no longer says it is on Instagram and can be sent again.

Listing needs only what linking needs. The rest takes one permission each, granted to the app on Facebook; the stored Page token gains them without being replaced:

| Permission | For |
|---|---|
| `instagram_manage_insights` | Views, reach, saves, average watch time |
| `instagram_manage_comments` | Turning comments on or off; reading, answering and hiding them in the Inbox |
| `instagram_manage_contents` | Deleting posts |

Facebook is asked which of them the token has (`debug_token`). What is missing isn't offered, and Settings › a Page › Instagram names it with **Check again**. When Facebook won't say, everything is offered and a refusal names the missing one.

What Instagram doesn't give shows as a dash or is left out: views of some older posts, likes when they are hidden, and the length, which is known only for movies posted from here. Some Reels with licensed music come without a file and open on Instagram instead. Views are one request a post, 8 at a time. Instagram can't be searched or filtered by type, so both narrow the posts loaded so far, with **Look further** for older ones.

Routes, super admin only, under `/api/pages/:id/instagram/posts`: `GET` (`?cursor=`), `GET /:postId`, `GET /:postId/play`, `PUT /:postId/comments`, `DELETE /:postId`.

## Comments in the Inbox
Inbox › Comments, for the super admin of a Page with a linked account: Instagram's comments sit in the same list as Facebook's and YouTube's, each with its mark, and one dropdown picks the source. They can be read, answered as the account, hidden and unhidden. Contributors see neither the comments nor their count. Nothing is answered by itself: automation and the assistant leave Instagram alone, and a person sends every reply.

`/api/cron/instagram` asks Instagram every 5 minutes, and so do opening and refreshing Comments (`server/src/instagram/comments.ts`). It lists the 50 newest posts and reads only those whose comment count moved or that were last read over an hour ago, 200 comments a post at most. A comment deleted on Instagram goes from the Inbox when its post is next read.

- Instagram takes no reply to a hidden comment, so the reply box gives way to **Unhide**. A reply to a reply lands under the first comment.
- Instagram gives apps no way to like a comment or to answer with a picture. Deleting a comment is possible there but isn't offered here.
- Replies are held to 2,200 characters, the caption limit; Instagram doesn't document one for comments.
- Comments by people Instagram has restricted aren't returned. A comment without a username shows as "Instagram user".

The routes are the Inbox's own (`server/src/routes/inbox.ts`).

## What is stored, and for how long
| | Kept |
|---|---|
| A movie's Reel: caption, AI answer, time, who approved it, status, Instagram's ids and link (`instagram_posts`) | Until the movie is deleted or the account is disconnected; for a video not posted from here, until the account is disconnected or the Page is removed |
| The movie's video, while Instagram still needs it | Until Instagram has it, 7 days past its posting time at most |
| The movie's video, when it didn't go to Instagram | 7 days after going live, so it can still be sent |
| Photos for Instagram alone (`instagram_files`) | Until Instagram has them or they are stopped, a day at most |
| An original uploaded again for Instagram (`instagram_files`) | Until Instagram has it or it is stopped, 7 days past its posting time at most (so up to 36 days for a scheduled one); a day if it was never sent |
| The caption AI wrote for a video, and the prompt it came from (`instagram_captions`; nothing from Instagram) | With the movie or the Page, also after disconnecting |
| The answer about AI | Until the account is disconnected, or a different one is connected |
| Who agreed to automatic sync, and when | Until it is turned off, or the account is disconnected |
| The account's id, username, name, picture link, follower count, today's post count and limit, who linked it and when (`instagram_accounts`) | Until disconnected, or the Page is removed |
| The same, for an account that can no longer be reached | 29 days after it was lost, then deleted by the daily job |
| Comments on the account's posts, with usernames, and the replies to them | 30 days after the last activity, or until the comment or its post is deleted or the account is disconnected |
| Notes on the people who comment there | Until the account is disconnected, or a different one is connected |

No token or other secret is stored for Instagram. **Disconnect** deletes the row at once and changes nothing on Instagram or Facebook. Removing the Page's token doesn't delete the row; the account shows **Reconnect** until the Page has a token again.

The daily job (`/api/cron/sync`) reads each linked account again, at most 20 a round, oldest first: one request for the account and one for the count. It marks an account as lost when Facebook refuses the token, names a missing permission, or no longer lists the account for the Page, and clears that by itself when it answers again. A different account linked to the Page never takes the stored one's place: the section asks to disconnect and connect it. A read that only failed changes nothing.

## Limits
- Linking and reading work with the real Facebook (2026-12-27): the daily limit reads 100, and a Page without `instagram_basic` got "no account", not an error.
- Sending a video that is already on Facebook works with the real Instagram (2026-12-27). The other ways of posting are tested against a stand-in only (`server/src/instagram/posting.test.ts`). Not confirmed with the real one: that `share_to_feed` and `is_ai_generated` are taken with a resumable upload, that Instagram fetches the cover from a signed storage link, and that a file near 300 MB, which is read into memory, is sent within the function's time and memory. For a video sent later, also not confirmed: that Instagram fetches a cover from Facebook's own picture link.
- The picture link is Instagram's own and expires; it is fetched again with each check.
- The account's posts are tested against a stand-in only (`server/src/instagram/library.test.ts`). Not confirmed with the real Instagram: listing, numbers, turning comments on or off and deleting with the Page's token, that the average watch time comes in milliseconds, and that its pictures and videos load under the site's rules (`media-src` in `vercel.json` allows `*.cdninstagram.com`).
- Posting at a chosen time is tested against a stand-in only; no scheduled post has gone to the real Instagram yet.
- Comments are tested against a stand-in only (`server/src/instagram/comments.test.ts`). Not confirmed with the real Instagram: that usernames of people outside the app come through, and that replying and hiding work with the Page's token.
- Photos and Reels on Instagram alone (below) are tested against a stand-in only (`server/src/aiApps/instagram.test.ts`). Not confirmed with the real one: that Instagram fetches the photos through the signed links, and that it takes `alt_text` and `is_ai_generated` as documented.
- Instagram's messages are not built. They would need Meta's App Review to reach people without a role on the app (`docs/instagram-plan.md` is kept outside the repository).
