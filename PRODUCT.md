# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Vue 3 + Vite + Tailwind CSS (TypeScript) frontend with Pinia for shared state; Node.js + TypeScript API (Fastify). Deployed on Vercel with Neon Postgres and a private Cloudflare R2 bucket. See DEPLOY.md.

## Users

A small team that runs one or more Facebook Pages built around video content.

- **Super admin (owner):** connects Pages, sets each Page's caption instruction and rules, invites people, and is the only one who publishes or schedules.
- **Contributors:** invited people who upload movies, write descriptions, and prepare captions and thumbnails for the Pages assigned to them, within daily limits.

## Product Purpose

A Facebook Page manager for video. A contributor uploads a movie and its thumbnail, AI drafts a caption and hashtags from a short description, and the super admin reviews, then publishes or schedules it as a Reel or a regular video. Home shows how each Page is performing, with an AI strategy built from that Page's own history. Success: a movie goes from upload to a scheduled, well-captioned post in minutes, and Home tells the owner what to post more of and when.

## Positioning

Self-hosted and bring-your-own-keys: each deployment uses its own Facebook Page tokens, storage and AI provider (Anthropic, Ollama or Vercel AI Gateway). Captioning uses the uploader's description plus a per-Page instruction tuned for Facebook discovery and shareability. Nothing publishes without a person's review.

## Operating Context

- The unit of work is one movie: one MP4 and one thumbnail, uploaded in the browser straight to private storage. One movie becomes one post.
- Per movie the uploader writes a short description; AI returns a caption and hashtags that can be edited, regenerated or refined.
- Each movie is marked as a Reel or a regular video and assigned to a Page.
- Thumbnails can be uploaded, picked from a video frame, or generated as AI artwork and titled in the browser.
- Publishing is scheduled or immediate, and owner-only; the app proposes posting slots from past performance.
- Several Pages are managed; movies, stats, settings and strategy are per Page.

## Capabilities and Constraints

- Roles and permissions are defined in DEPLOY.md's role table; the server enforces them.
- Facebook Page tokens are pasted by the super admin and stored encrypted; the app shows a clear "not connected" state without them.
- Storage, email and AI are optional to start: the app says plainly when one is not set up.
- Platform limits apply (function time and memory, Facebook's daily Reel cap); see DEPLOY.md, "Limits to know".

## Evidence on Hand

The mockups in `design/` are the original concept, drawn with fictional sample data ("Emberfall Tales") before the app was built; they predate uploads, roles and thumbnails and no longer match the product. No real Page metrics appear in this repository.

## Product Principles

1. The movie is the unit of work: every screen answers "what is waiting, and what happens next".
2. AI drafts, a person decides: nothing publishes without review.
3. Recommendations must cite the history they came from.
4. Many repetitions: optimise for speed and scanning.
5. Honest states: disconnected, empty and failed uploads are shown plainly.

## Accessibility & Inclusion

WCAG 2.1 AA contrast, full keyboard operation, and reduced-motion support.
