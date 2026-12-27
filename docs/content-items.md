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
