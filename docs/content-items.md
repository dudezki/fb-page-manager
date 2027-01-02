# One list for Facebook, YouTube and Instagram

Stage 1 of Figma board 105: the database holds each piece of content once, with a row for every copy of it on a
platform. Nothing on screen uses it yet; Content › Published still reads each platform live.

## What is stored

| Table | One row for | Notes |
|---|---|---|
| `content_items` | a piece of content on a Page | Holds what ties copies together for certain: the movie in this app (`batch_id`) and the video on the Page (`fb_video_id`). |
| `content_copies` | that piece on one platform | The platform's id, title, link, length, date, and the numbers last read. `gone_at` is set when a whole list was read and the copy was no longer in it. |
| `content_sync` | a Page | When its lists were last read and what came of it. |

Nothing secret is stored. A YouTube copy belongs to the channel row it was read from, an Instagram copy to the account
row: disconnecting either deletes its copies with it. A YouTube copy that was not seen for 30 days is deleted.

## How copies are tied together

Only by what is known for certain: a copy that went up from this app (its movie), or one sent later from a video on the
Page. Two copies with the same title and length are **not** joined; suggesting such matches for a person to confirm is a
later stage. A copy that becomes linked later joins the other item, and its own empty item is removed.

## The job

`GET /api/cron/content`, every 15 minutes (`vercel.json`), needs `CRON_SECRET`. It does nothing unless
`CONTENT_SYNC=on`. Each round takes the Pages that waited longest; a Page is read about once an hour.

It reads through the same functions as the Published page, so a platform that is off for the workspace, not connected
or in need of reconnecting is left as it is. One platform failing leaves the other two their turn. Each round logs one
`content_sync` line per Page with counts only.

Before switching it on: the privacy page must say that the app keeps what each platform lists.

## Limits

- **Long lists.** One round reads up to 200 Reels and 200 videos from Facebook, 200 videos from YouTube and 96 posts
  from Instagram. A longer list is stored as far as read, and nothing in it is marked as gone.
- **Why hourly.** Reading a channel uses YouTube's daily allowance (about 3 units per 25 videos), which uploads also
  need. Instagram counts one request per post for views.
- **Facebook numbers.** Views come from the daily sync (the newest 90 days). Likes and comments are not read for
  Facebook yet.
- **Not included yet.** Facebook photo and text posts, and anything that was never published.
- **Picture links.** Facebook's and Instagram's thumbnail links expire, so the stored one is good until the next read
  at most.
- **Never run against the real platforms.** Tested with a stand-in Facebook and a throwaway database
  (`content/content.test.ts`). YouTube and Instagram are read by code that is live already, but this job has not called
  it for real.

## To do, checked against the platforms (Figma 110)

Content › To do lists the movies that still have somewhere to go. For the super admin each row ends in its Post
buttons: All, Facebook, YouTube, Instagram. Code: `server/src/content/todo.ts` and `match.ts`, routes in
`server/src/routes/todo.ts`, screen in `web/src/components/content/` (`PostGroup`, `PostAnswer`, `PostAnswerBody`) and
`web/src/stores/todo.ts`.

**What a button shows** comes from two sources: what this app sent or was told, and the copies stored above.

| Mark | Means | From |
|---|---|---|
| Not there | Nothing known there | – |
| Already there | This app sent it (`youtube_uploads`, `instagram_posts`), a stored copy is tied to the movie, or a person said a post is this movie (`content_links`) | records |
| Looks posted | A stored copy with the same title (capitals, accents and punctuation ignored) and the same length within a second, tied to no movie | `content_copies` |
| On its way / Has a time | A send from this app that has not ended, or waits for its time | records |

A button is left out when the movie cannot go there: no channel or account on the Page, a wide (16:9) movie for
Facebook, a video too long or large for Instagram. A movie that is on every platform it can go to is left out of To do
(the status bar counts those and can show them); its row in the database does not change.

**Pressing a button** only checks (`POST /api/batches/:id/post-check`): the server reads that platform's newest two
pages now (`readNewest`), stores them, and answers one of: clear, already there, the same video, a similar story
(a title on any of the three, or of a published or scheduled movie of this app, that shares at least two key words and
60% of the shorter title's; no AI, no cost), or not ready (no caption, YouTube's or Instagram's questions not answered
in Settings, and so on). If the platform cannot be reached the answer rests on the last reading and says so.

**Posting** (`POST /api/batches/:id/post-to`) runs the same check again first, so two tabs or an AI app cannot post a
movie twice. Anything found stops the request with 409 and the answer, unless the person chose "Post anyway" for that
platform (`anyway`); "already there" and "not ready" are never passed. With Facebook among the places it posts as
the movie's page does (`publish`, YouTube and Instagram follow Facebook); without, YouTube and Instagram are sent
alone. It always posts now: a time is still set on the movie's page or the Calendar. YouTube gets the channel's saved
visibility and answers and the movie's saved YouTube words if it has them, else its title and caption; Instagram gets
the movie's caption and the account's AI answer.

**"It's the same video"** (`PUT`/`DELETE /api/batches/:id/same-video`) writes or removes a row in `content_links`.
It ties a movie to a post the platform lists that belongs to no movie; nothing is sent and the movie's status does not
change. This is the one place a person, not a certain link, joins a post to a movie, so it is kept apart from
`content_items`.

**"Check again"** (`POST /api/pages/:id/todo/check`) runs the full read of all three lists for the Page, also when
`CONTENT_SYNC` is off. With it off the list marks are only as fresh as the last "Check again" or button press.

Limits: only movies that wait (new, in progress, failed) are covered; a movie already on Facebook that is missing on
YouTube or Instagram does not come back into To do. Photo and text posts have no Post buttons. The sidebar's count of
new movies still includes those left out here. Tested with a stand-in Facebook and a throwaway database
(`content/todo.test.ts`, `content/match.test.ts`); not yet run against the real platforms.
