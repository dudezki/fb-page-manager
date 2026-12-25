# YouTube twin

A Page can be connected to one existing YouTube channel. New videos posted to the Page from Uploads can then go there too: one way, from Page Manager to YouTube. It is off until the server is set up and switched on.

## Setting it up
1. In a Google Cloud project, enable **YouTube Data API v3** and make an OAuth **web** client with the redirect address `<APP_URL>/api/youtube/callback`.
2. On the consent screen, add only the scopes `youtube.upload` and `youtube.readonly`.
3. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `YOUTUBE_SYNC=on`, then redeploy. `CRON_SECRET` must be set: sending happens in `/api/cron/youtube` every 5 minutes (`vercel.json`; needs the Vercel Pro plan).

Until Google verifies the app, at most 100 people can connect, and while the consent screen is in *Testing* each connection ends after 7 days. Before opening it to subscribers, the app's own terms must say people agree to the YouTube Terms of Service, and its privacy policy must name YouTube API Services and link the Google Privacy Policy.

To stop everything: `YOUTUBE_SYNC=off` and redeploy. Nothing more is sent; disconnecting still works, and stored videos are still deleted on time.

## Connecting
Settings › a Page › YouTube, super admin only. The sign-in at Google can be used once, within 10 minutes, by the person who started it (`state` and PKCE). Both permissions must be given. The channel found is shown by name, and is linked only after **Connect channel**. A channel can be linked to one Page, and a Page to one channel. The app can't create a channel: Google has no API for it.

## What is sent
- **Per video:** "Also post to YouTube" on the movie's page, with its own title, description and visibility. It starts off and private, and both questions (made for kids, realistic AI content) must be answered. After Facebook refuses a post, trying again keeps the last yes or no to YouTube.
- **Automatic sync:** off until agreed to in a dialog that names the channel and the settings. Who agreed, when and to what is stored; changing the settings asks again. It covers videos posted from Uploads afterwards, and one can be left out before posting. Posts confirmed through AI apps never go to YouTube.
- YouTube starts only after Facebook has accepted the video, and nothing on YouTube changes the Facebook post. A scheduled public video goes up private with the same publish time. Changing or cancelling the Facebook post later doesn't change YouTube.
- A cut-off upload goes on from the last byte YouTube has. If the very end isn't confirmed, the app stops and asks the person to look in YouTube Studio, so a video never goes up twice by itself.
- Google allows 100 uploads a day for the whole app, counted from midnight Pacific time; a workspace may use 10 (`server/src/youtube/quota.ts`). The rest wait for the next day.

## What is stored, and for how long
| | Kept |
|---|---|
| The stored video | Until YouTube is done with it, at most 7 days after posting |
| Google's token (encrypted), the channel's name, handle and picture, settings, upload records | Until disconnected |
| A sign-in nobody confirmed | 10 minutes |

**Disconnect** withdraws the permission at Google and deletes everything above at once; videos stay on YouTube. When Google refuses the token (removed in the Google Account, or expired), the token goes at once, uploads wait, and the rest is deleted after 7 days unless the channel is connected again. Channel details are refreshed daily and deleted if they can't be confirmed for 29 days. Removing a Page's Facebook token doesn't disconnect its channel.

Google withdraws an account's permission as a whole, so disconnecting one of several channels under the same Google account can also cut off the others. The question before disconnecting names the other connected Pages, and the next round checks them, so one that was cut off soon shows **Reconnect**.

## Limits
- Tested against a stand-in Google only (`server/src/youtube/youtube.test.ts`), never the real one.
- Older videos, statistics, and changing or deleting videos on YouTube aren't included.
- Thumbnails: JPG or PNG up to 2 MB, and the channel's phone number must be verified. Videos over 15 minutes need that too.
