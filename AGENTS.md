# AGENTS.md

Instructions for agents building an app from this template. Every coding tool reads this file: Codex directly, Claude
Code through `CLAUDE.md`. The person who owns these apps is Zach: "Zach" below means him.

This file holds the rules, limits and pitfalls. The steps, explanations and reference are in `docs/`: **read the
matching doc before that kind of work**. If a doc contradicts this file, this file wins: report it. A doc that only says
more is not a contradiction, and applies too.

| Before you                                                                                                         | Read                                                                                         |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| do any UI work                                                                                                     | [DESIGN.md](DESIGN.md)                                                                       |
| look for where something lives, or change the stack                                                                | [docs/architecture.md](docs/architecture.md)                                                 |
| add or change a table, page or route                                                                               | [docs/adding-tables-and-pages.md](docs/adding-tables-and-pages.md)                           |
| touch sign-in, sign-up, password reset, the account page, export or deletion                                       | [docs/auth.md](docs/auth.md)                                                                 |
| touch products, checkout, the webhook or refunds                                                                   | [docs/payments.md](docs/payments.md)                                                         |
| touch a setting, secret, binding, cron job, outside origin, email, log line, error report, alert, `/healthz` or CI | [docs/configuration-and-operations.md](docs/configuration-and-operations.md)                 |
| touch the waitlist, access modes, invites, `/admin`, usage counts or traffic sources                               | [docs/landing-page-stack.md](docs/landing-page-stack.md)                                     |
| add or change an end-to-end test                                                                                   | [docs/e2e-tests.md](docs/e2e-tests.md)                                                       |
| start a new app from the template                                                                                  | [docs/new-app.md](docs/new-app.md)                                                           |
| prepare a deploy, an owner-only change or a tear-down                                                              | [docs/deploy.md](docs/deploy.md)                                                             |
| look into a live problem                                                                                           | [docs/ops/runbook.md](docs/ops/runbook.md), [docs/ops/monitoring.md](docs/ops/monitoring.md) |
| change something that looks like a choice, or record a new one                                                     | [docs/decisions.md](docs/decisions.md)                                                       |

## What this is

A small full-stack web app that runs on Cloudflare Workers: server-rendered React pages, email + password accounts, a D1
(SQLite) database and Stripe Checkout in test mode. Every app in the Autonomous App Lab starts as a copy of it. Plans
and decisions live in `gebs2180/autonomy`.

Before changing routing, loaders, actions or middleware, read `.agents/skills/react-router/SKILL.md` and
`node_modules/react-router/docs/`: this is React Router 8, and v7 docs mostly apply.

## Commands

On Windows use `npm.cmd` (and `npx.cmd`) from PowerShell. The rest (seeding, the owner account, smoke test and more) are
in [docs/architecture.md](docs/architecture.md), "All commands".

| Command                                  | What it does                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| `npm install`                            | Install (exact versions; also generates `worker-configuration.d.ts`)                         |
| `npm run setup`                          | Once per clone: create `.dev.vars` with a generated auth secret, migrate local D1            |
| `npm run dev`                            | Dev server on http://localhost:5173 (port is fixed: it is `APP_URL`)                         |
| `npm run typecheck`                      | Generate types (Wrangler + React Router), then `tsc -b`                                      |
| `npm run lint` / `npm run format`        | ESLint (type-aware) + Prettier check / Prettier write                                        |
| `npm test`                               | All tests (`npx vitest run --project workers` or `--project node` for one)                   |
| `npm run e2e`                            | The critical journeys in a real browser, on its own local app                                |
| `npm run build` / `npm run preview`      | Production build into `build/` / build, then serve it locally on 5173                        |
| `npm run db:generate -- --name <change>` | New migration from `app/db/schema.ts`; `npm run db:migrate:local` applies it to the local D1 |

Zach runs anything that changes a server: `db:migrate:production`, `deploy:production`, `admin:create` with `--env`,
`wrangler d1 create`, `wrangler secret put`, and the first preview deploy. After that, CI runs `db:migrate:preview`,
`deploy:preview` and the smoke test on every merge to `main` ([docs/deploy.md](docs/deploy.md), step 8a). Sessions run
read-only checks only, and never the deploy or migrate scripts or `wrangler d1 migrations apply` for preview or
production.

While working, run only the tests for what you changed (`npx vitest run <file>`). Before opening a PR,
`npm run typecheck`, `npm run lint`, `npm test` and `npm run build` must pass: run them once, and again only if the code
changes after that. For money, auth, security and migrations, check as much as you need to.

## How to add a database table

- Give a new table an `id` primary key. Rows that belong to a user carry `userId` referencing `user.id` with
  `onDelete: "cascade"`. Read the generated SQL in `migrations/` before applying it, and add tests in `test/workers/`.
- A user-owned table goes into `USER_OWNED_TABLES` (`app/db/owned.server.ts`) and into `TABLES` in
  `test/workers/data-isolation.test.ts`. Every read and write a user makes on it goes through `ownedBy(db, user.id)`;
  only system code (the webhook, cron jobs, admin counts) uses `db` on it directly.
- A table holding personal data without a `user.id` foreign key needs a line in `deleteAccountLeftovers`
  (`app/lib/account.server.ts`) and in the privacy copy.
- Keep SQL portable (Drizzle's query builder, no D1-only SQL where a portable form exists). D1 has no interactive
  transactions: writes that must commit together go in one `db.batch([...])`.
- Keep migrations additive. One that drops, renames, deletes or rewrites rows, adds a trigger, or adds a
  `NOT NULL` column without a default fails CI unless it
  carries a `-- migration-guard: <why it is safe>` line, because a rollback keeps the newer schema.

## How to add a page or route

- Every route goes into `app/routes.ts` and into `test/workers/auth-guards.test.ts`: `PROTECTED_PATHS`, or
  `PUBLIC_ROUTES` with a reason. Pages export `meta` with a title like `` `Page · ${site.name}` ``.
- A page for signed-in users calls `requireUser(request, context)` at the top of the loader AND the action: a parent
  route's check does not protect a child.
- Validate form input with zod in the action and return `data({ error }, { status: 400 })` on bad input. Redirect only
  to paths that passed `safeRedirectPath` (`app/lib/redirects.ts`).
- JSON endpoints return `Response.json(...)`, with `Cache-Control: no-store` when the data is private.
- Follow `DESIGN.md`, with `app/components/ui`: one `h1`, labels on every field, `autoComplete` on personal data, errors
  in a `FormAlert`, everything usable by keyboard with a visible focus ring (`ring-ring`, not `ring-ring/50`: check each
  component `npx shadcn add <name>` brings in). `app/app.css` and `DESIGN.md` change together.

## Auth

- Email verification is required before sign-in; passwords are 15 to 128 characters; sign-in, sign-up and email
  endpoints are rate limited, with counters in D1.
- Sign-up makes no account for an address in `ADMIN_EMAILS` (`npm run admin:create` does), and answers as it does for an
  address that already has one.
- Auth forms call Better Auth from the browser (`app/lib/auth-client.ts`). Server-side `auth.api.*` calls skip its
  origin checks and rate limits: don't use them for user-facing sign-in or sign-up.
- A confirmation link works in one step only in the browser that signed up; anywhere else the person must choose a new
  password. Keep it so: a password typed before the address was confirmed proves nothing.
- Deleting an account requires the password (a `hooks.before` in `app/lib/auth-config.server.ts`). The account export
  covers everything stored about the user, without tokens or hashes, cells defused against spreadsheet formulas.
- After changing Better Auth options or plugins, regenerate its tables:
  `npx auth@1.7.29 generate --config scripts/auth-schema.config.ts --output app/db/auth-schema.ts --yes`, then
  `npm run db:generate`.

## Payments

- Every product (`app/lib/products.ts`, prices in cents) has a Stripe `taxCode` that fits what it sells. Managed
  Payments is set explicitly on every Checkout Session, on by default; only digital, fully automated products qualify
  (others set `managedPayments: false`). With it on, don't add `automatic_tax`, `tax_id_collection`,
  `payment_method_types`, shipping or statement-descriptor options: Checkout refuses them.
- The webhook, not the success page, marks a purchase paid. It verifies the signature on the raw body, ignores sessions
  whose `metadata.appUrl` isn't this app's `APP_URL`, and records the event id in `stripe_event` in the same D1 batch as
  its effects. Effects are idempotent upserts that never downgrade a paid purchase. Emails or API calls triggered by an
  event go on a Queue keyed on the event id.
- A full refund or a lost dispute revokes the purchase for good; a partial refund keeps access. Gate what a purchase
  unlocks on `hasPaidPurchase` (status `paid` only).
- Local webhooks: Zach runs
  `stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,charge.refunded,charge.dispute.closed --forward-to localhost:5173/api/stripe/webhook`
  and pastes the printed secret and a test key into `.dev.vars`. The list is `WEBHOOK_EVENTS` in
  `app/lib/stripe-events.ts`; a test keeps this command in step with it.

## Configuration, security and operations

- `wrangler.jsonc`: the top level is **local only**, plus `env.preview` and `env.production`. Bindings, `vars` and
  `secrets` are not inherited: repeat them in every environment.
- A new secret goes into `secrets.required` (all three environments), `.dev.vars.example` (name only) and `parseConfig`
  (`app/lib/config.server.ts`). Only `SENTRY_DSN` and `MAINTENANCE_BANNER` stay out of `secrets.required`, on purpose:
  they are optional and must not block a deploy.
- Cron jobs go in `app/lib/jobs.server.ts`; count the account's Cron Triggers first (5 on Workers Free). A new job step
  gets a label and hint in `app/lib/alerts.server.ts`. Zach creates R2 buckets and Queues.
- CSP (`app/lib/security-headers.server.ts`): scripts never get `'unsafe-inline'` or `'unsafe-eval'`; a new third-party
  origin goes into the one matching directive. Static files get their headers from `public/_headers`.
- Log through `log.info("event.name", { fields })`. Never log secrets, tokens, cookies, URLs with query strings or, for
  a bad setting, its value. Errors go through `reportError`; Sentry gets no headers, cookies, bodies or user fields, and
  every string sent is scrubbed of addresses and tokens. Alerts carry no personal data or error messages.
- User mail goes through `getMailer` (`app/lib/mailer.server.ts`), so it is counted. Deployed, the `MAIL` binding is
  required and `EMAIL_FROM` must be at exactly `autoshed.app`.

## Landing-page stack

Switches in `wrangler.jsonc` `vars`, in every environment: `WAITLIST_ENABLED`, `ACCESS_MODE` (`"open"`, `"invite"` or
`"closed"`: who may create an account), `CHECKOUT_ENABLED` and `EARLY_ACCESS_BANNER`.

- A landing page uses `ACCESS_MODE` `"closed"`, a first version `"invite"`; both turn checkout off. Each app's mode is
  Zach's call. (Session, 2026-12-18) Early access means free, invite-only accounts: `"invite"`, checkout off and the
  banner on, in `env.preview` only. It isn't a launch. (Zach, 2026-12-18, autonomy PR #155)
- `requireAdmin` in every `/admin` loader AND action; anyone but a confirmed address in `ADMIN_EMAILS` gets 404. With
  `WAITLIST_ENABLED` off, drop `TURNSTILE_SECRET_KEY` from `secrets.required`, but keep `ADMIN_EMAILS`.
- Invite codes are stored only as a hash, shown once, and stay out of logs and `Referer` headers.
- Usage counts are counts only: no emails, names, row content or per-user figures. Page views use no cookies.
- The home page's privacy note promises what the code stores: change them together. Replace the template copy
  (`WAITLIST_QUESTION`, the home page text) before a page goes out, and keep the "who runs this" line under the form.

## Tests

- Workers tests use the fake keys in `vitest.config.ts`, never real ones, and stub outbound `fetch`; mail goes to a
  stand-in `MAIL` binding. Helpers in `test/workers/helpers.ts`: `createSignedInUser`, `createAppContext`, `routeArgs`,
  `post`. They run with every switch on and `ACCESS_MODE` `"open"`.
- Storage is isolated per test file, not per test: use unique emails and ids within a file.
- Write fake Stripe-looking values from parts (`["sk", "test", "x"].join("_")`) so secret scanners stay quiet.
- Property tests (`*.property.test.ts`) run from a fixed seed with `npm test`; to replay a failure, see
  [docs/property-tests.md](docs/property-tests.md). `npm run mutation` (Stryker on the landing-page stack, about 20
  minutes, not in CI): [docs/mutation-testing.md](docs/mutation-testing.md).

## End-to-end tests

`npm run e2e`; once per computer, `npx playwright install chromium` first. How they work and how to add a journey:
[docs/e2e-tests.md](docs/e2e-tests.md).

- **Don't change an end-to-end test to make it pass; ask the main session.** A failing journey means the app no longer
  does what a user was promised, until the main session says the promise changed.
- No retries: a test that fails once has failed. Find elements by role, label or text, never a CSS class or a test id,
  and never use a fixed wait.
- Import `test` and `expect` from `e2e/fixtures.ts`, never from `@playwright/test`. `queryDb` only reads.
- Get a new journey's list of what the user sees agreed first. Then break the app on purpose, check the failure names
  the step, put the break in the PR body and revert it.
- Nothing leaves the computer: a new outside service needs a stand-in in `e2e/harness/fakes.ts` and its host in
  `e2e/harness/outbound.ts`. App code gets no test-only route or switch.
- A new main screen gets a `findOverflow(page)` step in `worst-case.spec.ts`.

## Rules

- **Secrets**: never read, print or commit `.dev.vars`, `.env` or any real key. Zach pastes every real secret himself
  (`.dev.vars`, `wrangler secret put`). The repo is public: commit nothing secret, not even test keys.
- **Security findings**: when a change fixes or reveals a security problem, its details (path, line, how to trigger it)
  go in a note in the private repo `gebs2180/autoshed-private`, named in your report to the main session. The PR title,
  body and commit message say only "security fix, details recorded privately" until the fix is deployed; then the main
  session may add the details to the PR. (Zach, 2026-12-20)
- **Live keys**: never add a live Stripe key (`sk_live_`/`rk_live_`) or set `STRIPE_ALLOW_LIVE_KEYS` to `"true"`. Only
  Zach does that, in production, at launch. The app refuses live keys otherwise.
- **Trademarks**: no Pokémon names, logos or card art (or any other company's) in code, copy, images or test data
  without Zach's written legal OK. CI's lint job runs `node scripts/check-banned-terms.ts`, which fails on the terms in
  `scripts/banned-terms.json` in file names, code, assets, tests and docs. Changing that list or its allowlist is Zach's
  call. (Zach, 2026-12-04)
- **Accounts and servers**: make no changes to Zach's Cloudflare, Stripe, Resend or GitHub settings. Personal accounts
  only, nothing from an employer.
- **Sign-in and users' data**: changing who can sign in or act as whom (the auth model, roles, owner scoping) and any
  destructive change to a database that holds real users' data are Zach's calls. A session that needs one stops and asks
  the Autoshed main session. (Zach, 2026-12-20)
- **Deny rules**: `.claude/settings.json` stops Claude Code from reading `.env*` and `.dev.vars*` (not the `.example`
  files) and from running commands that deploy, roll back, change secrets, write to or export remote D1, write to R2 or
  KV (local too) or Queues, migrate or create accounts on preview or production, change the Stripe account
  (`stripe trigger` too: its events reach every app on it), or discard work, force-push or change GitHub settings. Don't
  run those in any form or with any tool: the file matches command text only, so `sh -c`, scripts, `npx --yes wrangler`,
  `git -C` and the like get past it. Changing that file is Zach's edit. `/code-review` follows `REVIEW.md`. (Zach,
  2026-12-17)
- **Owner-only files**: a pull request that touches a file on `.github/owner-paths.json` (among them `.claude/**`,
  `.github/**`, `REVIEW.md`, every `AGENTS.md` and `CLAUDE.md`, `scripts/check-*.ts`, `scripts/lib/is-main.ts`,
  `scripts/banned-terms.json`, `stryker.config.json`, `wrangler.jsonc`, `vite.config.ts`, `react-router.config.ts`,
  `.env*`, `scripts/own-hosts.json`, the sign-in, admin, invite and row-ownership files, and the two tests that hold
  the workflows and this gate), deletes or renames a journey or a migration, or adds a migration that drops, renames,
  deletes or rewrites rows, adds a trigger or adds a `NOT NULL` column without a default (guard line or not) fails
  `owner-paths` until Zach has read it and added the label `owner-approved`. A session never adds, removes or
  recreates that label: it says in its report that the PR needs it, and waits. A new commit removes it. Keep such
  changes in a PR of their own where you can. (Zach, 2026-12-20; [docs/deploy.md](docs/deploy.md), "Owner-only files")
- **Agent hold**: a pull request from a branch that starts with `claude/agent-` (a builder or ops run) fails
  `agent-hold` until somebody has read it and added the label `agent-pr-read`. The Autonomy main session adds it; the
  run that opened the pull request never does. A new commit removes it. Other work doesn't use that branch prefix.
  (Autonomy main session, 2026-12-29; [docs/deploy.md](docs/deploy.md), "Agent hold")
- **Git**: never push to `main`. Branch, open a PR with `--body-file`, turn on auto-merge
  (`gh pr merge <n> --merge --auto`). Run `/code-review` on the diff before committing: high for auth, money and
  security changes.
- **Dependencies**: exact versions only (`.npmrc` has `save-exact`). A new package with an install script needs an entry
  in `allowScripts` in `package.json`; add one only when the script is needed. Held majors: TypeScript 7 until
  typescript-eslint supports it, ESLint 10 until eslint-plugin-jsx-a11y does, `@types/node` on the Node runtime's major
  (24). Dependabot's minor and patch PRs merge themselves once every required check passes; majors wait for a person.
- **Line endings**: LF (`.gitattributes`). On Windows, write files with an editor or tool that keeps LF.

## Known pitfalls

- Port 5173 must be free: `APP_URL` and Better Auth's trusted origin are `http://localhost:5173`.
- First load after installing may show "504 Outdated Optimize Dep" in dev: reload.
- `npm run typegen` after changing `wrangler.jsonc` or adding a route, or types go stale.
- The top-level Wrangler environment refuses to serve on a non-localhost hostname. Never deploy it: always deploy with
  `npm run deploy:preview` or `npm run deploy:production`.
- The deploy scripts refuse anything but a clean `main` that matches `origin/main` (`scripts/check-deploy.ts`): a deploy
  from a stale checkout once left a merged fix off the preview. Check `/healthz`'s `commit` after a deploy.
- A merge to `main` deploys the preview once the repository has `CLOUDFLARE_API_TOKEN`: a migration merges and goes live
  together. A red `deploy preview` job means the preview may be half-updated: read its log (docs/deploy.md, step 8a).
- Locally, verification and reset links are printed in the dev server's terminal.
- Stripe's package prints sourcemap warnings under Vite; `vitest.config.ts` filters them.

## Start a new app

Zach creates the repository; then follow [docs/new-app.md](docs/new-app.md). Zach runs every step that changes
Cloudflare or Stripe. Live Stripe keys come last, from Zach, at launch.
