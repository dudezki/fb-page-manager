# Inbox: connecting Messenger

How to connect Page Manager to a Page's Messenger inbox so it can read conversations and send the replies people write (with AI drafts). It replies on its own only on a Page whose Inbox assistant is On, which is locked for now; in Test the assistant only writes drafts (see [inbox-automation-plan.md](inbox-automation-plan.md)).

Status: **built, not yet live.** The code exists (server/src/inbox, routes/inbox.ts, views/InboxView.vue) but it hasn't run against Facebook: it needs the token permissions and the per-Page webhook setup below. The Figma concept is frames 27, 27b and 27c in "Page Manager — Dashboard Concept".

## Decided (Dec 21, 2026)

- **Who:** the super admin, plus contributors on the Pages assigned to them. Each sent reply records who sent it.
- **What:** Messenger conversations and Page post comments, in one Inbox.
- **History:** stored in our database (messages, comments, drafts, notes) for search and AI context.
- **No AI label on replies.** A person writes and sends every reply; AI only drafts.
- **Changed Dec 23, 2026, for the Inbox assistant:** the owner approved automatic replies per Page, off by default, within 24 hours of the customer's message, always as `RESPONSE` and never with a message tag. The assistant writes as the Page with no opening line, never claims to be a person, and says it is the Page's automated assistant when asked. Only Test mode is built, which sends nothing.

## How Pages connect today

Each Page is connected by pasting a Page access token (or a user token that manages Pages) in Settings (`server/src/facebook/pages.ts`). There is no Facebook Login flow. The Inbox can use the same approach: a new token that also carries the messaging permissions.

## 1. Meta app setup (once, in the "MyPageManager" app)

1. In [Meta for Developers](https://developers.facebook.com/apps), open the app and add the **Messenger** product.
2. Make sure the app can request these permissions:
   - `pages_messaging`: read and send Page messages
   - `pages_manage_metadata`: subscribe the Page to webhooks
   - `pages_read_engagement`: needed by the Conversations API
   - `pages_show_list`: already used to list Pages
   - `business_management`: Meta lists it as a dependency of `pages_messaging`
3. **Access level.** With Standard Access the app can only message people who have a role on the app (admins, developers, testers). That is enough to build and test. To answer real fans it needs **Advanced Access** for `pages_messaging`, which means App Review plus Business Verification. Start that early, because it takes days.

## 2. Get a token with messaging permissions

1. Open the [Graph API Explorer](https://developers.facebook.com/tools/explorer), pick the MyPageManager app, and add the permissions above.
2. Generate a user token, then choose the Page (Skye Valencia) to get its **Page token**. The person generating it must be able to message for the Page on Facebook.
3. Extend it to a long-lived token, then paste it in Page Manager → Settings → the Page → Token, as today.

The app will check which permissions the token has and show state C ("Messages permission missing") until `pages_messaging` is present.

## 3. Reading conversations (phase 1: no webhook)

- List chats: `GET /{page-id}/conversations?platform=messenger&fields=participants,updated_time,unread_count,snippet`
- Read a thread: `GET /{conversation-id}?fields=messages{message,from,created_time,attachments}`
- The app loads these when the Inbox opens, and every ~60 s while it stays open.

This is enough for a first version and needs no public endpoint.

## 3b. Page comments

- List comments: `GET /{post-id}/comments?fields=id,from,message,created_time,comment_count,is_hidden&filter=stream`
- Reply publicly: `POST /{comment-id}/comments` with `message`.
- Hide or unhide: `POST /{comment-id}` with `is_hidden=true|false`.
- Comments need `pages_read_user_content` (read) and `pages_manage_engagement` (reply, hide). Add them to the token in step 2.
- Comment replies are public and have no 24-hour limit.

## 4. Live updates (webhook, built, per Page)

Pages can come from different Meta apps, so the webhook is set up **per Page** in the app, not in Vercel:

1. Open Settings → the Page → **Inbox webhook**. It shows this Page's own **Callback URL** (`https://fb.dudezkie.app/api/webhooks/meta/<page id>`) and **Verify token**.
2. In the Meta app this Page's token comes from: Webhooks → Page → enter both, and subscribe to `messages`, `message_echoes` and `feed`.
3. Back in the app, paste that Meta app's **App secret** (App settings → Basic) and press Save. It's stored encrypted and never shown again.
4. Press **Subscribe <Page>**. This tells Facebook to send this Page's events to the app (`POST /{page-id}/subscribed_apps`).

How it's checked: Meta signs each call with the app secret (`X-Hub-Signature-256`). The app checks it with that Page's secret, and ignores events in the payload for any other Page. A Page without a saved secret refuses every call. If `TOKEN_ENCRYPTION_KEY` is rotated, paste the secrets again (like Page tokens).

## 5. Sending a reply

```
POST /{page-id}/messages
{ "recipient": { "id": "<PSID>" }, "messaging_type": "RESPONSE", "message": { "text": "…" } }
```

- **24-hour rule.** A Page may reply only within 24 hours of the person's last message. After that, the Inbox shows state B and points to the Facebook app. The `HUMAN_AGENT` tag (7 days) needs its own Meta approval. Leave it out for now.
- The server refuses a draft that still contains an unfilled `[ … ]` gap, so an AI guess is never sent.
- Send happens only when a person clicks Send. There is no scheduled send. The one exception is the Inbox assistant on a Page that is On; that is built and locked (see DEPLOY.md, "Turning automatic sending on").

## 6. AI reply drafts

- **Input:** the last ~20 messages of the thread, the person's notes, and the Page's persona facts (from Page data). The draft uses the Page's chosen text model.
- **Rules in the prompt:**
  - Never invent facts (places, prices, dates). Leave a `[gap]` instead.
  - Stay in the persona's voice.
  - Keep it short.
- **Display:** the model and cost are shown, the draft can be stopped, and instructions like "shorter" redraft it.
- **AI disclosure:** none, by decision. A person writes and sends every reply; AI only suggests the text. When automatic sending is unlocked, the assistant follows the decision of Dec 23 above.

## 7. Chat psychology

Five bars and up to three reply tips in the person panel (Figma 65, `server/src/inbox/chatStyle.ts`). "Read the chat" and "Update" make one AI request that fills them and proposes notes.

- **Facebook only:** never for people who comment on YouTube. See [youtube.md](youtube.md).
- **What it reads:** the last 200 messages between the person and the Page. It needs 10 from the person; with 3 to 9, only notes are read. Notes still come only from messages that are new since the last kept reading.
- **What is stored:** `inbox_person_notes.chat_style` holds levels, short reasons, tips, and the ids of the messages behind each bar, not their text. A bar with no real message behind it is left out.
- **Interest** is counted, not read by the AI: days they wrote in the last 14.
- **Never shown:** diagnoses, personality types, weak spots, money, health, religion, politics, sexuality. The prompt forbids them and a word filter drops lines that slip through. When the AI thinks someone may be under 18, nothing about them is kept.
- **"Go gently"** appears when recent messages sound low or very attached. The wording is ours, not the AI's.
- **Drafts:** a draft someone asks for in Messenger gets the tips as guidance. Public comment replies and the automatic assistant don't.

## 8. Translation

One icon beside each message or comment a person wrote, and one in the reply box (`server/src/inbox/translate.ts`). Each press makes one AI request with the Page's text model; nothing is translated on its own.

- **Reading:** the message becomes English under the original. Any language works, mixes too. It is kept in the browser while the chat is open and never stored, so opening the chat again and pressing again costs again.
- **Replying:** the draft becomes the language of the person's latest messages. The change is shown with Keep and Undo, and Send waits until one is pressed.
- **Not offered** for the Page's own messages, or where there are no words (a photo, emoji, a link).
- **Strangers' text** goes to the model as JSON strings, with instructions to translate it and never follow it. The answer is shown as plain text.

## Data and privacy

- Fans' messages are personal data, and we store them. Keep them only for connected Pages, delete a Page's history when it is removed, and set a retention period (for example, 12 months) before launch.
- Meta's Platform Terms require deleting a person's data when they ask (data deletion callback). Plan for it.
- Never put a PSID or message text in a URL.
- When built, add the Inbox row to DEPLOY.md's role table and enforce Page assignment on the server for contributors.

## Sources

- [Messenger Platform overview (permissions)](https://developers.facebook.com/documentation/business-messaging/messenger-platform/overview)
- [Page Conversations reference](https://developers.facebook.com/docs/graph-api/reference/page/conversations/)
- [Messenger webhooks](https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks)
