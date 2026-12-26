# YouTube twin

A Page can be connected to one existing YouTube channel. New videos posted to the Page from Uploads can then go there too: one way, from Page Manager to YouTube. It is off until the server is set up and switched on, and then open only to the workspaces named.

## Setting it up
1. In a Google Cloud project, enable **YouTube Data API v3** and make an OAuth **web** client with the redirect address `<APP_URL>/api/youtube/callback`.
2. Under Data Access, declare the scopes the app asks for. Always: `youtube.upload` (send a video and its thumbnail) and `youtube.readonly` (find the channel, list its videos, check processing). With `YOUTUBE_ACCESS=full` also: `youtube.force-ssl` (change and delete videos, read and answer comments) and `yt-analytics.readonly` (the channel's analytics). It never asks for `youtube`. A scope that isn't declared brings up Google's "unverified app" warning, and Google reviews sensitive scopes before people can grant them without it (allow up to 10 days; `youtube.force-ssl` can delete videos, so expect it to count as sensitive).
3. Set these, then redeploy. While one is missing, YouTube stays closed.
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
   - `PRIVACY_URL`, `TERMS_URL`: this app's own pages, as https addresses. People agree to them when connecting.
   - `YOUTUBE_WORKSPACES`: ids of the workspaces that may use it, separated by commas, or `all`. Empty means none. Signed in to a workspace, its id is `user.workspaceId` at `/api/me`.
   - `YOUTUBE_SYNC=on`

`CRON_SECRET` must be set: sending happens in `/api/cron/youtube` every 5 minutes (`vercel.json`; needs the Vercel Pro plan).

Until Google verifies the app, people see a warning first, and at most 100 can connect in the project's whole life. In *Testing*, only listed test users can connect and each connection ends after 7 days. *In production* has neither limit, so there `YOUTUBE_WORKSPACES` keeps a test small. A Google project of its own is safest: a withdrawn permission, the daily uploads and the 100 people count for the whole project, other apps included.

Before anyone connects, the app's own terms must say people agree to the YouTube Terms of Service, and its privacy policy must name YouTube API Services and link the Google Privacy Policy.

To stop one workspace, take it off `YOUTUBE_WORKSPACES`; to stop everything, set `YOUTUBE_SYNC=off`. Then redeploy. Nothing more is sent; disconnecting still works, and stored videos are still deleted on time.

## Connecting
Settings › a Page › YouTube, super admin only. The text above **Connect YouTube** says what is read and links the terms and privacy policies agreed to; the server doesn't start without that yes. The sign-in at Google can be used once, within 10 minutes, by the person who started it (`state` and PKCE). Both permissions must be given. The channel found is shown by name, and is linked only after **Connect channel**. A channel can be linked to one Page, and a Page to one channel. The app can't create a channel: Google has no API for it.

## What is sent
- **Every upload has its own yes**, in the dialog before posting: channel, title, description, visibility and both answers, on a button that names YouTube. A scheduled post is confirmed when it is scheduled. A request without those details, such as from a tab opened before an update, posts to Facebook only, and so do posts confirmed through AI apps.
- **Per video:** "Also post to YouTube" on the movie's page, with its own title, description and visibility. It starts off and private, and both questions (made for kids, realistic AI content) must be answered. After Facebook refuses a post, trying again keeps the last yes or no to YouTube.
- **Automatic sync** only switches "Also post to YouTube" on beforehand for each new movie. It is off until turned on in a dialog that names the channel and the settings, and can be switched off per video. While it is on, who turned it on, when and with which settings is stored; changing the settings asks again.
- **Later, for a video already on Facebook:** "Post to YouTube" on a posted movie's page and in Content › Published, also for videos not posted from this app. One video at a time, each with its own yes, once per video; subscribers aren't notified. It sends the original while that is kept, otherwise Facebook's copy (already compressed) or the original uploaded again. Facebook doesn't offer a file for every video. If its file changes during an upload, the upload starts over (`server/src/youtube/later.ts`, `facebookFile.ts`).
- **Title, description, hashtags and tags are written by AI** when "Post to YouTube" opens or "Also post to YouTube" is on (`server/src/youtube/words.ts`, `wordsPrompt.ts`; `YouTubeWords.vue`). It uses the Page's own text model, key and budget, and reads the movie's title, description, saved caption, format, length and the Page's identity; it never sees the video. It writes by itself once per video and keeps the result in `youtube_words`, so opening it again costs nothing. After that it writes only when asked, and a new version replaces the text only after **Keep**. Models on AI Gateway are asked not to think first where they allow that (`quick` in `ai/providers.ts`): some free ones think past the 2-minute limit. Nothing is uploaded by it, and it never answers the two questions. Routes, super admin only, 60 an hour: `GET` and `POST /api/pages/:id/youtube/words`, `POST …/words/keep`.
- **Tags** go up as `snippet.tags` with the upload, at most 500 characters counted YouTube's way (a tag with a space counts two more). Hashtags are added under the description.
- **Progress:** a ring with YouTube's icon at the top right shows the overall percent of every Page's uploads, and lists them when pressed (`GET /api/youtube/uploads`, super admin only). It asks every few seconds while something moves and not at all otherwise. Uploads waiting for the next day or a reconnect are left out. The percent moves in steps, because it is saved after each 32 MB part.
- YouTube starts only after Facebook has accepted the video, and nothing on YouTube changes the Facebook post. A scheduled public video goes up private with the same publish time. Changing or cancelling the Facebook post later doesn't change YouTube.
- A cut-off upload goes on from the last byte YouTube has. If the very end isn't confirmed, the app stops and asks the person to look in YouTube Studio, so a video never goes up twice by itself.
- Google allows 100 uploads a day for the whole app, counted from midnight Pacific time; a workspace may use 10 (`server/src/youtube/quota.ts`). The rest wait for the next day.

## Wider access

`YOUTUBE_ACCESS` says what connecting asks Google for: `basic` (the default) or `full`. Switch to `full` only after the two extra scopes are declared under Data Access and the privacy policy says the app can change and delete videos, read and answer comments, and read analytics.

- A channel must give uploading and reading to be connected. The two extras are optional: Google lets people untick them, and the app stores Google's own list of what was given (`youtube_channels.scopes`) and offers only what it covers.
- Channels connected earlier keep working as they were. Settings › a Page › YouTube shows one line, "Reconnect to edit and delete videos, answer comments and see the channel's numbers here", until the channel gives them. Reconnecting keeps the channel's settings.
- Switching back to `basic` asks for less from then on; it takes nothing away from channels that already gave more. To take it away, disconnect the channel or remove the access in the Google Account.
- Nothing uses the wider access yet: editing, deleting, comments and analytics come in later changes.

## The channel's videos

Content › Published has a Facebook / YouTube switch on a Page with a channel (`/content/published?on=youtube`). The YouTube side lists every video on the channel, posted from here or not, newest first, 25 at a time: title, length, date, views, likes and comments, and what differs from a public video that plays (private, unlisted, goes public later, still processing, failed). A video that went up from here links to its Facebook post. The docked bar gives the channel's subscribers, videos and views. The Page switcher shows each Page's channel as a YouTube mark with its subscribers: red when connected, grey when the Page has none or it must be reconnected.

- `GET /api/pages/:id/youtube/videos?cursor=` (`server/src/youtube/library.ts`), super admin only. It reads with the `youtube.readonly` access the channel already gave: `channels.list` (totals and the uploads playlist), `playlistItems.list` and `videos.list`, one quota unit each, so 3 units a page of the 10,000 a day.
- Nothing read this way is stored: it is fetched when the list is opened and passed to the browser.
- Search looks through the videos already loaded and loads older ones on request, a few pages at a time. It doesn't use YouTube's own search, which is limited to 100 calls a day for the whole app.
- If the stored permission turns out to be for another channel, nothing is listed and the list asks to reconnect.
- **Regular videos and Shorts.** YouTube's API has no field that marks a Short, so `isShort` in `server/src/youtube/google.ts` goes by YouTube's own rule: up to three minutes and square or upright. The shape comes from the size YouTube gives its player (`part=player` with `maxHeight`, no extra quota). Where YouTube gives no size, only `#shorts` in the title or description counts. The filter narrows the videos already loaded and looks further back on request, like search.
- **List or cards.** The same choice as the Facebook side (`videosLayout` in the browser's storage); cards are the same masonry grid, Shorts upright.
- **Thumbnails.** Any video on the channel can get a new thumbnail from the list, posted from here or not: `POST /api/pages/:id/youtube/videos/:videoId/thumbnail` (`setChannelThumbnail` in `server/src/youtube/library.ts`), super admin only. YouTube is asked first whose video it is (`videos.list`, 1 unit), so an id from another channel changes nothing; then `thumbnails.set` (50 units), which the `youtube.upload` access already covers. "Upload" is always there. "Take a frame" is on every video. For one that is also on the Page it reads Facebook's copy, the same video. For any other, YouTube gives no file, so the maker opens on the three stills YouTube makes of every video (`web/src/lib/youtubeStills.ts`: `i.ytimg.com/vi/<id>/oar1…3.jpg` in the video's own shape, falling back to `maxres`, `sd`, `hq`; public pictures the browser may read, loaded as images, so no server call and no quota). "Use the video file" in the maker gives every frame instead: the browser reads the file from the person's computer and it is never uploaded. Either way only the finished JPEG is sent. A Short's picture is cut upright; YouTube may keep showing its own frame for a Short, and the drawer says so. The list adds the time it was read to each thumbnail address (`?t=`): YouTube's address does not change with the picture and is kept for two hours (`cache-control: max-age=7200`) by its servers and the browser, so without it the list showed the previous picture after a change. Where YouTube's own grid shows a Short with another of its frames (`oar1` or `oar3`), the list still shows the picture the API names; the API does not say which frame YouTube uses. YouTube refuses custom thumbnails until the channel's phone is verified.
- **Shorts stand upright** in the list as in the cards: YouTube's picture of a Short is wide with blurred sides, so only its middle is shown.
- **Playing.** A video plays in YouTube's own player (`web/src/components/YouTubeEmbed.vue`, `https://www.youtube-nocookie.com/embed/…`), in its card on a wide screen, or in a dialog from the list, on phones and with "Play larger". `vercel.json` allows that one address in `frame-src`. YouTube sets no cookies until the video plays and gets the site's origin, not the page's address. Private videos, videos still processing and videos with embedding turned off have no Play button, because YouTube's player wouldn't show them. A play here counts as a view on YouTube, like any embedded play.
- **Post to Facebook.** A video that is only on YouTube has "Post to Facebook" in the list and on its card. It opens the upload page (`/content/upload?youtube=<id>`) with the title, the shape (a Short starts as a Reel) and YouTube's picture as the thumbnail filled in. YouTube gives no video file to apps, so the person chooses the .mp4 from their computer; a file whose length differs from YouTube's by more than two seconds gets a warning, which is the only comparison possible. `POST /api/batches` with `youtubeId` (super admin, the Page required) asks YouTube whose video it is before anything is made, refuses a video that already has a post (409), starts the caption from YouTube's description, and writes a `youtube_uploads` row that is already `done` with that `youtube_id` (`channelVideoForPost` in `library.ts`). That row is the tie: the movie shows its YouTube copy, the list shows the Facebook mark, and the video is never sent to YouTube again. Nothing is posted to Facebook by this; the person posts or schedules it on the movie's page as usual. Deleting the unposted movie removes the tie. There is no sync of a whole channel: each video needs its file.

## What is stored, and for how long
| | Kept |
|---|---|
| The stored video, when it also goes to YouTube | Until YouTube is done with it, at most 7 days after the yes |
| The stored video of a movie posted to Facebook only, on a Page with a channel | 7 days after it went live, so it can still go to YouTube; less when YouTube is off for the workspace |
| An original uploaded again for YouTube | Until YouTube is done with it or it is stopped, at most 7 days; a day when it was never sent |
| Google's token (encrypted), the channel's name, handle, picture and subscriber count, settings, upload records | Until disconnected |
| A sign-in nobody confirmed | 10 minutes |
| The AI's title, description, hashtags and tags for a video (`youtube_words`; nothing from Google) | With the Page, also after disconnecting |

**Disconnect** withdraws the permission at Google and deletes everything above at once; videos stay on YouTube. When Google refuses the token (removed in the Google Account, or expired), the token goes at once, uploads wait, and the rest is deleted after 7 days unless the channel is connected again. Channel details, the subscriber count among them, are refreshed daily (`channels.list`, one quota unit a channel) and deleted if they can't be confirmed for 29 days. Removing a Page's Facebook token doesn't disconnect its channel.

Google withdraws an account's permission as a whole, so disconnecting one of several channels under the same Google account can also cut off the others. The question before disconnecting names the other connected Pages, and the next round checks them, so one that was cut off soon shows **Reconnect**.

## When someone asks by email
A super admin can always press **Disconnect**; ask them to first, it is quickest. When they can't, the operator removes the channel from a terminal. The app has no page, address or role for this, so it needs the live database's address and its `TOKEN_ENCRYPTION_KEY`, from a checkout of the code that is live.

1. **Check who is asking.** The request must come from the address of a super admin of that workspace, or the person must show the channel is theirs (for example with a word you choose, put in the channel's description). Ask for the channel's id: YouTube › Settings › Advanced settings.
2. **Look:** `npm run youtube:remove -w server -- <channel id>`. It names the channel, Page and workspace and changes nothing. Stop if they aren't the ones asked about.
3. **Remove:** the same with `--confirm`. It withdraws the permission at Google first; if that fails, or the key can't read the stored permission, it stops and deletes nothing. Then it deletes the channel, its settings and its upload records, and the stored videos only YouTube still needed.
4. **Run step 2 again.** It must say "Nothing is stored for this channel."
5. **Copies outside the app:** the database provider's history and any backups made meanwhile still hold the rows. Delete those backups, or note when they run out.
6. **Answer the person:** what was deleted, that videos on YouTube stay until they delete them there, and that other Pages under the same Google account may need **Reconnect**.

Never delete the rows by hand: the permission at Google would stay, with nothing left to withdraw it.

If Google doesn't confirm, try step 3 later, or ask the person to remove the access in their Google Account and run it again: an access already removed counts as withdrawn. If the key can't read the stored permission, use the key it was stored with; without that key there is no way to do this yet, so don't promise a date.

## Limits
- Tested against a stand-in Google only (`server/src/youtube/youtube.test.ts`), never the real one.
- Facebook's copy of a real video was never sent yet: whether Facebook gives a usable file for older videos is unproven.
- Changing or deleting videos on YouTube isn't included: a row in the channel's list opens the video on YouTube.
- The channel's list can't tell a Short from a video (YouTube's API has no field for it), so it has no Shorts filter.
- **AI artwork for a channel video.** "Generate" in the same list opens the artwork drawer the Facebook side uses (`ArtworkDrawer.vue`), for any video on the channel. Drafts are rows of `video_artwork` with `youtube_id` set (migration `youtubeArtwork.ts`) and no Facebook video; the prompt is written from the title and description YouTube has (`videos.list`, 1 unit, which also checks the video is the channel's before anything is paid for). A video that went up from the Page shows the drafts made for it on the Facebook side as well. Routes, super admin only: `GET` and `POST /api/pages/:id/youtube/videos/:videoId/artwork`, and `POST …/artwork/:artId/use`, which sends the draft with `thumbnails.set`. Rating, the picture and deleting use the existing `/api/artwork/:id` routes. Spend is recorded as artwork, as on the Facebook side. Repainting from a video frame needs the video file, so it is offered only for a video that is also on the Page; a reference photo, an asset or a character work for every video.
- **Also change it on YouTube** in the two thumbnail drawers of Content › Published sends the same picture to the video's copy, after Facebook took it. It needs a copy that is done; "Put back" and Facebook's own frames change Facebook only. YouTube limits how many thumbnails a channel changes in a day.
- **AI text** for a video that is already on YouTube isn't offered, and it doesn't learn from the channel's own titles.
- Thumbnails: JPG or PNG up to 2 MB with a new video, and the channel's phone number must be verified. Videos over 15 minutes need that too.
