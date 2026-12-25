# AI integrations: the MCP server

Lets an AI app (ChatGPT, Claude) work with the Pages a super admin chose. It is a remote MCP server at `https://<your address>/api/mcp`, inside the same API: same accounts, same Page tokens, same drafts, uploads and publishing code. Facebook tokens stay on the server.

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
| Files from an AI app | `server/src/aiApps/media.ts`, `safeFetch.ts` |
| Public addresses (discovery, tokens, MCP) | `server/src/routes/mcp.ts` |
| Settings and consent | `server/src/routes/aiConnections.ts` |
| Its screens | `web/src/views/ConnectAiView.vue` (consent), `web/src/components/settings/Ai*.vue` (Settings › AI integrations) |

Nothing in it is specific to ChatGPT except two pieces of metadata other apps ignore (`openai/fileParams`, `mcp/www_authenticate`).

## Publishing takes two steps
1. The app calls, for example, `publish_photo`. The picture is fetched and stored, the request is written down as **waiting**, and an `approval_id` comes back. Nothing reaches Facebook.
2. After the person says yes, the app calls `confirm_action`. What runs is what was written down in step 1, not anything sent later. A movie that was changed, moved or posted in between is refused.

With "Only in Page Manager", step 2 is a button in the app instead. Deleting always is.

**What approval in the chat rests on:** the server can't see the conversation. It relies on the AI app to ask, and on ChatGPT's own confirmation for tools marked as changing things. To not depend on that, choose "Only in Page Manager".

**Never twice.** Only one caller can move a request from waiting to running, and it never goes back. Repeating a request, also from another AI app, returns the first one's result for 24 hours unless `allow_duplicate` is set. If Facebook gives no clear answer the request ends as **unknown** and is never retried.

## Permissions
`pages:read` (always), `pages:publish`, `pages:manage`, `pages:delete`. Each call checks: the token, the connection isn't revoked, the person is still an active super admin, the workspace isn't suspended, the permission, the tool's own switch, and the Page. Tokens are stored as hashes; access lasts 1 hour, refresh 60 days and changes on each use. A code or an old refresh token used twice ends the connection.

Limits per connection: 120 calls a minute, 40 prepared posts an hour.

## Files
ChatGPT passes a file as a temporary link (`openai/fileParams`). The server downloads it at once: https only, public addresses only (checked when connecting, against DNS tricks), up to 3 redirects, type read from the bytes. JPEG or PNG up to 10 MB; MP4 up to 100 MB. Kept in the private bucket under `ai-media/`, deleted once posted or declined, or after 24 hours. A video becomes a movie in Uploads when it is approved: its copy goes once Facebook has it, and stays there to retry or delete if the post failed. For larger videos, upload in Page Manager and use `list_uploads` with `upload_id`.

## What Facebook doesn't allow
- **Who sent Stars**: no documented API. `get_star_senders` says so.
- **Who reacted**: totals by type only.
- **Editing posts**: only ones this app published.
- **Names on comments**: some are withheld.

## Setup
No new variable is required. `APP_URL` must be the public address (it is the sign-in server's identity). Optional: `AI_CLIENT_HOSTS`, the hosts of AI apps that may connect (default `chatgpt.com,claude.ai`).

Facebook permissions on each Page token: `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, `pages_manage_posts`, `pages_manage_engagement`, `read_insights`.

One migration adds five tables (`ai_connections`, `ai_auth_codes`, `ai_tokens`, `ai_actions`, `ai_media`) and changes none.

To switch it off: revoke every connection, or set `AI_CLIENT_HOSTS` to a host that doesn't exist to stop new ones.
