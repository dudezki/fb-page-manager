# Page Manager

A self-hosted manager for Facebook Pages that post video. Upload a movie, let AI draft the caption and thumbnail, review it, then publish or schedule it as a Reel or a regular video.

You run your own copy with your own Facebook Page tokens, storage and AI keys. Nothing publishes without a person's review.

> Not affiliated with or endorsed by Meta. "Facebook" is a trademark of Meta Platforms, Inc.

## What it does

- **Uploads:** large MP4s go from the browser straight to a private Cloudflare R2 bucket, in resumable parts.
- **Captions:** AI writes a caption and hashtags from your short description, using an instruction and rules you set per Page. Works with Anthropic, Ollama or Vercel AI Gateway.
- **Thumbnails:** upload an image, pick a video frame, or generate AI artwork, then crop and title it in the browser.
- **Characters:** fictional AI personas per Page, each with a look, a caption voice and a reference set of images that keeps the same person in every picture.
- **Photo posts:** generate a realistic photo from a prompt (with a character) or upload one, have AI write the caption in the character's voice, and post it to the Page.
- **Publishing:** post now or schedule, as a Reel or a regular video, with suggested time slots based on past performance.
- **Insights:** per-Page stats and an AI strategy that cites the posts it is based on.
- **Team:** a super admin invites contributors by email, assigns them Pages and sets daily limits. Only the super admin publishes.

## Stack

| Part | Technology |
|---|---|
| Web app (`web/`) | Vue 3, Vite, Tailwind CSS, Pinia, TypeScript |
| API (`server/`) | Node.js 22.12+, Fastify, zod, TypeScript |
| Database | Postgres (built for Neon) |
| File storage | Cloudflare R2, private bucket |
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

Found a vulnerability? Please report it privately to the maintainer rather than opening a public issue.

## Contributing

Forks are welcome: adapt it to your own Pages freely. Pull requests are reviewed as time allows and may not be merged.

## Licence

Code: [MIT](LICENSE). The bundled fonts (Geist, Geist Mono) are under the SIL Open Font License 1.1; their licence texts are in [`web/public/fonts/`](web/public/fonts/).
