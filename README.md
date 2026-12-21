<p align="center">
  <img src="docs/readme/hero.png" alt="Page Manager: upload movies, make AI photo posts in a character's voice, and answer your inbox. Shown: the Posts page as masonry cards on desktop and phone" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Vue_3-42b883?logo=vuedotjs&logoColor=white" alt="Vue 3">
  <img src="https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Tailwind_CSS-06b6d4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS">
  <img src="https://img.shields.io/badge/Node.js_22-5fa04e?logo=nodedotjs&logoColor=white" alt="Node.js 22">
  <img src="https://img.shields.io/badge/Postgres-4169e1?logo=postgresql&logoColor=white" alt="Postgres">
  <img src="https://img.shields.io/badge/Cloudflare_R2-f38020?logo=cloudflare&logoColor=white" alt="Cloudflare R2">
  <img src="https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white" alt="Vercel">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue" alt="MIT licence"></a>
</p>

**Page Manager** is a self-hosted manager for Facebook Pages. Upload movies, make AI photo posts in a character's voice, and answer your inbox, with a person reviewing everything before it goes out. You run your own copy with your own Facebook Page tokens, storage and AI keys.

> Not affiliated with or endorsed by Meta. "Facebook" is a trademark of Meta Platforms, Inc.

## What it does

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/readme/icons/upload.svg" width="28" height="28" alt=""><br>
      <b>Uploads</b><br>
      <sub>Large MP4s go from the browser straight to a private Cloudflare R2 bucket, in resumable parts.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/readme/icons/wand.svg" width="28" height="28" alt=""><br>
      <b>AI captions</b><br>
      <sub>A caption and hashtags from your short description, using the instruction and rules you set per Page.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/readme/icons/image.svg" width="28" height="28" alt=""><br>
      <b>Thumbnails</b><br>
      <sub>Upload an image, pick a video frame or generate AI artwork, then crop and title it in the browser.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/readme/icons/user.svg" width="28" height="28" alt=""><br>
      <b>Characters</b><br>
      <sub>Fictional AI personas, each with a look, a caption voice and a reference set that keeps the same face in every picture.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/readme/icons/sparkles.svg" width="28" height="28" alt=""><br>
      <b>Photo posts</b><br>
      <sub>A realistic photo from a prompt or an upload, a caption in the character's voice, posted to the Page.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/readme/icons/calendar.svg" width="28" height="28" alt=""><br>
      <b>Publishing</b><br>
      <sub>Post now or schedule, as a Reel or a regular video, with time slots suggested from past performance.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/readme/icons/inbox.svg" width="28" height="28" alt=""><br>
      <b>Inbox</b><br>
      <sub>Messenger chats and Page comments in one place, with AI reply drafts that a person edits and sends.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/readme/icons/chart.svg" width="28" height="28" alt=""><br>
      <b>Insights</b><br>
      <sub>Per-Page stats and an AI strategy that cites the posts it is based on.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/readme/icons/users.svg" width="28" height="28" alt=""><br>
      <b>Team</b><br>
      <sub>Invite contributors by email, assign them Pages and set daily limits. Only the super admin publishes.</sub>
    </td>
  </tr>
</table>

## A look inside

<p><b>Home:</b> the numbers that matter, who is uploading what, and an AI strategy for the week that cites its evidence.</p>
<img src="docs/readme/home.png" alt="Home: follower, reach and view stats, contributors, weekly AI strategy, best times to post and top posts">

<table>
  <tr>
    <td width="50%" valign="top"><b>New post</b><br><sub>Generate a photo with a character and reference images, then let AI write the caption.</sub><br><br><img src="docs/readme/compose.png" alt="New post: image model, prompt, character, clothes and background references, drafts and caption"></td>
    <td width="50%" valign="top"><b>Posted</b><br><sub>What it cost, which model made it, and how it is doing on Facebook.</sub><br><br><img src="docs/readme/posted.png" alt="Posted details: cost, model, prompt, reference images, caption and the Facebook preview with reactions"></td>
  </tr>
</table>

<p><b>Inbox:</b> Messenger chats and comments, with an AI draft that names what it doesn't know.</p>
<img src="docs/readme/inbox.png" alt="Inbox: conversation list, a chat thread, an AI reply draft with a warning, and notes on the person">

<sub>Screens are from the design concepts, filled with sample data.</sub>

## Stack

| Part | Technology |
|---|---|
| Web app (`web/`) | Vue 3, Vite, Tailwind CSS, Pinia, TypeScript |
| API (`server/`) | Node.js 22.12+, Fastify, zod, TypeScript |
| Database | Postgres (built for Neon) |
| File storage | Cloudflare R2, private bucket |
| AI | Anthropic, Ollama or Vercel AI Gateway (text); AI Gateway image models (photos and artwork) |
| Hosting | Vercel (static site, one function, a daily cron) |

## What you need

- Node.js 22.12 or later
- A Postgres database (a Neon branch works)
- A Cloudflare R2 bucket and API token, for uploads
- A Facebook Page access token for each Page you manage
- A key for one AI provider (Anthropic, Ollama or Vercel AI Gateway)
- A Gmail account with an app password, for invite and reset emails

## Run it locally

```bash
cp .env.example .env
```

Fill in `.env` (each variable is explained in the file; `OWNER_EMAIL` is your own address), then:

```bash
npm install
```

```bash
npm run dev
```

The app is at http://127.0.0.1:5173. Tables are created on the first request. Send yourself the super admin invite:

```bash
npm run owner:invite -w server -- --send
```

## Deploy

[DEPLOY.md](DEPLOY.md) covers the Vercel, Neon and R2 setup step by step, the full role table, and the limits to know about.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Starts the API and the web app together |
| `npm run build` | Builds the web app, then the server |
| `npm run test` | Runs the server tests |
| `npm run typecheck` | Type-checks both workspaces |

## Security

- Passwords are hashed with scrypt; sessions and invite links are stored only as hashes.
- Facebook Page tokens are encrypted at rest (AES-256-GCM) with `TOKEN_ENCRYPTION_KEY`.
- The storage bucket is never public; files are read only through the signed-in API.
- Never commit `.env`. Rotate any key that leaks.

Found a vulnerability? Please report it privately; [SECURITY.md](SECURITY.md) explains how.

## Contributing

Forks are welcome: adapt it to your own Pages freely. Changes reach `main` only through a reviewed pull request; [CONTRIBUTING.md](CONTRIBUTING.md) explains how, and everyone follows the [Code of Conduct](CODE_OF_CONDUCT.md). Reviews happen as time allows, and not every pull request will be merged.

## Licence

Code: [MIT](LICENSE) © 2026 Lucky John Faderon. Use it, change it and share it, commercially too; keep the copyright notice.

The bundled fonts (Geist, Geist Mono) are under the SIL Open Font License 1.1, and the model maker marks come from the MIT-licensed LobeHub icons. Details and trademarks: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
