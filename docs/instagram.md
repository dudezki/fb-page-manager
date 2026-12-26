# Instagram twin

A Page can be linked to the Instagram professional account that is connected to it on Facebook: one Page, one account. This first stage only reads: it finds the account, links it after a yes, and shows its name, picture, followers and today's post count. Nothing is posted to Instagram yet. It is off until the server is switched on, and then open only to the workspaces named.

## Setting it up
1. The Instagram account must be Professional (Business or Creator) and linked to the Page on Facebook (the Page's settings › Linked accounts).
2. The Page's token needs `instagram_basic` and `pages_read_engagement` to read the account. `instagram_content_publish` is not needed to link it, but today's post count stays hidden without it, and posting will need it. Make the new token and paste it in Settings › Connect a Page; the Page keeps everything else.
3. Set these, then redeploy. While one is missing, Instagram stays closed.
   - `PRIVACY_URL`, `TERMS_URL`: this app's own pages, as https addresses (the same ones YouTube uses). They must name Instagram before it is switched on.
   - `INSTAGRAM_WORKSPACES`: ids of the workspaces that may use it, separated by commas, or `all`. Empty means none.
   - `INSTAGRAM_SYNC=on`

There is no second sign-in and no second secret: every read uses the Page's own token, in the request header. While the Meta app is unpublished, this works for accounts of people with a role on that app; others need Meta's App Review and Business Verification.

To stop one workspace, take it off `INSTAGRAM_WORKSPACES`; to stop everything, set `INSTAGRAM_SYNC=off`. Then redeploy. Nothing more is read; disconnecting still works, and rows for accounts out of reach are still deleted on time.

## Connecting
Settings › a Page › Instagram, super admin only, on a tablet or larger screen. Opening the section asks Facebook which account the Page has (`GET /{page}?fields=instagram_business_account{…}`) and stores nothing. The account is shown by name and linked only after **Connect account**; the server then asks Facebook again and links only the account it names, so an id from anywhere else links nothing. An account can be linked to one Page.

What the section says for each answer:

| Facebook's answer | Shown |
|---|---|
| An account | The account and **Connect account** |
| The Page, with no account | The steps to link one, and that a token without `instagram_basic` looks the same |
| A missing permission | Which permissions the token needs, and **Reconnect the Page** |
| The token is refused, or the Page has none | **Reconnect the Page** |
| Anything else, or no answer | Facebook's reason and **Try again** |

Routes, super admin only (`server/src/routes/instagram.ts`, `server/src/instagram/account.ts`): `GET /api/pages/:id/instagram` (what is stored), `POST …/instagram/check` (asks Facebook; 30 an hour a person), `POST …/instagram/connect`, `DELETE …/instagram`. `GET /api/pages` adds each Page's account for the Page menu; contributors are never sent it.

## What is stored, and for how long
| | Kept |
|---|---|
| The account's id, username, name, picture link, follower count, today's post count and limit, who linked it and when (`instagram_accounts`) | Until disconnected, or the Page is removed |
| The same, for an account that can no longer be reached | 29 days after it was lost, then deleted by the daily job |

No token or other secret is stored for Instagram. **Disconnect** deletes the row at once and changes nothing on Instagram or Facebook. Removing the Page's token doesn't delete the row; the account shows **Reconnect** until the Page has a token again.

The daily job (`/api/cron/sync`) reads each linked account again, at most 20 a round, oldest first: one request for the account and one for the count. It marks an account as lost when Facebook refuses the token, names a missing permission, or no longer lists the account for the Page, and clears that by itself when it answers again. A different account linked to the Page never takes the stored one's place: the section asks to disconnect and connect it. A read that only failed changes nothing.

## Limits
- Tested against a stand-in Facebook only (`server/src/instagram/instagram.test.ts`), never the real one.
- Not confirmed with a real token: that a Page without `instagram_basic` gets an error and not simply no account, and whether Instagram's daily limit reads 100 or 50.
- The picture link is Instagram's own and expires; it is fetched again with each check.
- Posting Reels and photos, the account's posts, comments and messages are later stages (`docs/instagram-plan.md` is kept outside the repository).
