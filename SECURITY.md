# Security policy

## Reporting a vulnerability

Please **don't open a public issue** for a security problem. Report it privately through GitHub instead:
**Security → Report a vulnerability** on this repository ([direct link](https://github.com/dudezki/fb-page-manager/security/advisories/new)).

Include what you found, how to reproduce it and what it could expose. You'll get a reply as soon as the maintainer can, and credit in the fix if you'd like it.

## Supported versions

Only the latest `main` is supported. Forks are maintained by their owners.

## Running your own copy safely

- Never commit `.env` or any real key. `.env.example` lists every variable with no values.
- Generate your own `TOKEN_ENCRYPTION_KEY` and `CRON_SECRET`. Don't reuse anyone else's.
- Keep the Cloudflare R2 bucket private; the app only reads files through the signed-in API.
- Rotate any key that leaks: Facebook Page tokens, R2 keys, AI keys, the Gmail app password.
- `TRUST_PROXY` stays unset unless you run behind a proxy you control (see `.env.example`).

## What the app already does

- Every API route needs a signed-in session except sign-in itself, the scheduled sync (bearer secret, checked in constant time) and the Meta webhook (Meta's signature, checked per Page).
- Passwords are hashed with scrypt; sessions and invite links are stored only as hashes.
- Facebook Page tokens are encrypted at rest with AES-256-GCM.
- Cross-site writes are refused, and the site sends a strict Content Security Policy.
