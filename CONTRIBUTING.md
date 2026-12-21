# Contributing

Thanks for wanting to help. Forks are welcome: adapt Page Manager to your own Pages however you like. Changes come back to this repository through pull requests.

## Before you start

- **Questions and ideas:** open a [feature request](https://github.com/dudezki/fb-page-manager/issues/new?template=feature_request.yml) first for anything larger than a small fix, so we can agree on the approach before you write it.
- **Bugs:** use the [bug report](https://github.com/dudezki/fb-page-manager/issues/new?template=bug_report.yml) form.
- **Security problems:** never in a public issue. Follow [SECURITY.md](SECURITY.md).

## Set up

Follow "Run it locally" in the [README](README.md). Use your **own** Postgres database (a Neon dev branch works), your own R2 bucket and test Facebook Pages. Never point a local copy at someone else's production database.

## Make the change

1. Fork the repository and create a branch from `main` (`fix/upload-retry`, `feat/schedule-photo-posts`).
2. Keep the change focused: one fix or one feature per pull request, with no unrelated reformatting.
3. Follow what's already there:
   - TypeScript on both sides; validate API input with zod; check sign-in and roles on the server.
   - Vue 3 with `<script setup>`, Tailwind classes and the existing components (`Icon`, `Drawer`, `ModelLogo`…).
   - Changing who can see or do what? Update the role table in [DEPLOY.md](DEPLOY.md) in the same pull request.
   - A schema change goes in a new migration; never edit one that has shipped.
4. Add or update tests for server logic (`server/src/**/*.test.ts`, Node's built-in test runner).

## Check it

```bash
npm run test
```

```bash
npm run typecheck
```

```bash
npm run build
```

For anything you can see, try it in the browser on a phone-sized and a desktop-sized window.

## Open the pull request

- Describe what changed and why, and how you checked it. Add before/after screenshots for interface changes.
- Never include real tokens, keys, passwords, Page IDs or people's messages, in code, screenshots or logs.
- `main` is protected: every pull request needs an approving review and resolved conversations, and merges keep a linear history.
- Reviews happen as time allows, and not every pull request will be merged. A declined change can still live happily in your fork.

By contributing, you agree that your contribution is licensed under the project's [MIT License](LICENSE) and that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
