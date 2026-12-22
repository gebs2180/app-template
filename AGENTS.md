# AGENTS.md

Instructions for agents building an app from this template. Every coding tool reads this file: Codex directly,
Claude Code through `CLAUDE.md`. Read this file, then `DESIGN.md` before any UI work.
The person who owns these apps is Zach: "Zach" below means him.

## What this is

A small full-stack web app that runs on Cloudflare Workers: server-rendered React pages, email + password accounts,
a D1 (SQLite) database and Stripe Checkout in test mode. Every app in the Autonomous App Lab starts as a copy of it.
Plans and decisions live in `gebs2180/autonomy`.

## Stack

| Layer    | Choice                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------- |
| Runtime  | Cloudflare Workers (`nodejs_compat`), Wrangler 4, Node 24 locally and in CI (`.nvmrc`)            |
| Web      | React Router 8 framework mode (SSR), React 19, Vite 8 with `@cloudflare/vite-plugin`, TS strict   |
| UI       | Tailwind CSS 4, shadcn/ui (`radix-vega` style, lucide icons), Atkinson Hyperlegible Next font     |
| Data     | D1 through Drizzle ORM; migrations by drizzle-kit, applied by `wrangler d1 migrations apply`      |
| Auth     | Better Auth: email + password, email verification, password reset; sessions and rate limits in D1 |
| Payments | Stripe Checkout (test mode), webhook at `/api/stripe/webhook`                                     |
| Email    | The lab's shared mail Worker (`MAIL` service binding); logged to the terminal locally             |
| Tests    | Vitest 5: `workers` project in workerd (`@cloudflare/vitest-plugin`), `node` project for scripts  |

React Router: this is v8 (what Cloudflare's template installs today); v7 docs mostly apply. Read
`.agents/skills/react-router/SKILL.md` and the installed docs in `node_modules/react-router/docs/` before
changing routing, loaders, actions or middleware.

## Commands

On Windows use `npm.cmd` (and `npx.cmd`) from PowerShell.

| Command                                              | What it does                                                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `npm install`                                        | Install (exact versions; also generates `worker-configuration.d.ts`)               |
| `npm run setup`                                      | Once per clone: create `.dev.vars` with a generated auth secret, migrate local D1  |
| `npm run dev`                                        | Dev server on http://localhost:5173 (port is fixed: it is `APP_URL`)               |
| `npm run db:seed`                                    | Local demo account (prints its password) and sample notes                          |
| `npm run admin:create -- --env preview`              | Zach: create or reset the owner account (also `--env production`, `--local`)       |
| `npm run typecheck`                                  | Generate types (Wrangler + React Router), then `tsc -b`                            |
| `npm run lint` / `npm run format`                    | ESLint (type-aware) + Prettier check / Prettier write                              |
| `npm test`                                           | All tests (`npx vitest run --project workers` or `--project node` for one)         |
| `npm run e2e`                                        | The critical journeys in a real browser, on its own local app ("End-to-end tests") |
| `npm run build`                                      | Production build into `build/`                                                     |
| `npm run preview`                                    | Build, then serve the build locally on 5173                                        |
| `npm run smoke -- <url>`                             | Read-only checks against a running app (CI runs it against the preview)            |
| `npm run db:generate -- --name <change>`             | New migration from `app/db/schema.ts`                                              |
| `npm run db:migrate:local`                           | Apply migrations to the local D1                                                   |
| `npm run typegen`                                    | Regenerate `Env` types and route types after editing `wrangler.jsonc` or routes    |
| `npm run new-app -- <slug> "<Name>" "<description>"` | Rename a fresh copy (see "Start a new app")                                        |

Zach runs anything that changes a server: `db:migrate:production`, `deploy:production`, `wrangler d1 create`,
`wrangler secret put`, and the first preview deploy. After that, CI runs `db:migrate:preview`, `deploy:preview` and
the smoke test on every merge to `main` ([docs/deploy.md](docs/deploy.md), step 8a). Sessions run read-only checks
only, and never the deploy or migrate scripts.

While working, run only the tests for what you changed (`npx vitest run <file>`). Before opening a PR,
`npm run typecheck`, `npm run lint`, `npm test` and `npm run build` must pass: run them once, and again only if the code
changes after that. For money, auth, security and migrations, check as much as you need to.

## Layout

```
app/
  root.tsx                 Layout, header, skip link, error boundary
  routes.ts                Route table (add every new route here)
  routes/                  Pages and resource routes (api.*, healthz)
  components/ui/           shadcn/ui components (generated, then themed by tokens)
  components/              App components (AuthLayout, FormAlert, TextLink, Turnstile)
  db/schema.ts             Drizzle schema (app tables); db/auth-schema.ts is generated by Better Auth
  db/owned.server.ts       USER_OWNED_TABLES and ownedBy(db, userId), the owner-scoped queries (the account export
                           and the isolation test read the list)
  lib/*.server.ts          Server-only code: config, auth, payments, email, logging, security headers, and the
                           landing-page stack (waitlist, rate-limit, page-views, turnstile, admin)
  lib/                     Shared code: site name, products, redirects, auth client, waitlist copy, traffic sources
  entry.server.tsx         SSR with a per-request CSP nonce
  app.css                  Design tokens (must match DESIGN.md)
workers/app.ts             Worker entry (Sentry only with a DSN); workers/handler.ts does config checks, context,
                           headers, logging; workers/scheduled.ts runs the Cron Triggers (app/lib/jobs.server.ts)
migrations/                SQL migrations (generated; review before applying)
scripts/                   setup-local, seed, smoke, check-deploy, preview-url, new-app, create-admin, check-banned-terms (Node,
                           type stripping); scripts/lib/admin-sql.ts is create-admin's SQL, also tested in workerd
test/workers/              Tests that run in workerd with a real local D1
test/node/                 Tests for scripts and repository checks (design tokens)
e2e/                       End-to-end journeys (Playwright) and their harness; see "End-to-end tests"
```

Request flow: `workers/app.ts` → `createFetchHandler` (validates config, builds the app context, adds security
headers and session cookies, logs one line) → React Router → loaders and actions read
`getApp(context)` for `{ env, config, db, ctx, requestId }`.

## How to add a database table

1. Add the table to `app/db/schema.ts` (use the `timestamps` helper; give it an `id` primary key; when rows belong
   to a user, a `userId` column referencing `user.id` with `onDelete: "cascade"`).
2. `npm run db:generate -- --name add_<table>`, then read the generated SQL in `migrations/`.
3. `npm run db:migrate:local`, and use it in loaders and actions through `getApp(context).db`.
4. A user-owned table goes into `USER_OWNED_TABLES` in `app/db/owned.server.ts`, and every read and write a user
   makes goes through `ownedBy(db, user.id)`: it adds `where user_id = <user>` to selects, updates and deletes and
   sets `userId` on inserts, so an id from the client only ever matches the caller's own rows. Only system code
   (the webhook, cron jobs, admin counts) uses `db` directly on these tables.
5. Add the table to `TABLES` in `test/workers/data-isolation.test.ts`: a sample row, a change, and a check through
   the routes that use it. The test fails while a table referencing `user.id` is missing from either list, proves
   user B can't read, change or delete user A's rows through `ownedBy` and the routes, and fails when a route or
   `app/lib/*.server.ts` module queries the table with `db` directly (system modules are listed in the test).
6. Add other tests in `test/workers/` (each test file gets a fresh, migrated database).

Keep SQL portable: use Drizzle's query builder and avoid D1-only SQL where a portable form exists, so an app can
move to Postgres (through Hyperdrive) when it outgrows D1. D1 has no interactive transactions: use
`db.batch([...])` for writes that must commit together.

## How to add a page or route

1. Create `app/routes/<name>.tsx` and add it to `app/routes.ts`, then `npm run typegen`.
2. Export `meta` with a title like `` `Page · ${site.name}` ``, a `loader` and, for forms, an `action`.
3. If it needs a signed-in user, call `requireUser(request, context)` at the top of the loader AND the action.
   A parent route's check does not protect a child: React Router runs loaders in parallel and clients can call any
   route's loader or action directly.
4. Add the route to `test/workers/auth-guards.test.ts`: to `PROTECTED_PATHS` (the test then proves anonymous
   visitors are turned away) or, with a reason, to `PUBLIC_ROUTES`. The test fails until you do.
5. Build the UI from `app/components/ui` and follow `DESIGN.md`: one `h1`, labels on every field, `autoComplete`
   on personal data, errors in a `FormAlert`, everything usable by keyboard with a visible focus ring.
6. Validate form input with zod in the action; return `data({ error }, { status: 400 })` on bad input.
7. Redirect only to paths that passed `safeRedirectPath` (`app/lib/redirects.ts`).

Resource routes (JSON endpoints) return `Response.json(...)` with `Cache-Control: no-store` when the data is
private. A shadcn component you need: `npx shadcn add <name>` (uses the pinned CLI), then check that its focus ring
uses `ring-ring` (not `ring-ring/50`) so it stays visible.

## Auth

- Config: `app/lib/auth-config.server.ts`. Email verification is required before sign-in; passwords are 15 to 128
  characters (`MIN_PASSWORD_LENGTH`, following NIST SP 800-63B rev. 4 for a password that is the only factor);
  sign-in, sign-up and email endpoints are rate limited (counters in D1).
- Auth forms call Better Auth from the browser (`app/lib/auth-client.ts`) so its origin checks and rate limits
  apply. Server-side `auth.api.*` calls skip both: don't use them for user-facing sign-in or sign-up.
- After changing Better Auth options or plugins, regenerate its tables:
  `npx auth@1.7.29 generate --config scripts/auth-schema.config.ts --output app/db/auth-schema.ts --yes`, then
  `npm run db:generate`.
- The emailed confirmation link works in one step only in the browser that signed up (a signed cookie,
  `app/lib/email-confirmation.server.ts`). Opened anywhere else, it leads to `/reset-password?confirm=1`: the person
  chooses a password, which replaces the one typed at sign-up and confirms the address. Any completed password reset
  confirms the address too. Keep it so: a password typed before the address was confirmed proves nothing.
- Locally, verification and reset links are printed in the dev server's terminal.
- The account page (`/account`) exports everything stored about the user as one CSV (`/account/export.csv`:
  account fields, sessions and sign-in methods without tokens or hashes, every table in `USER_OWNED_TABLES`, cells defused) and deletes the
  account through Better Auth's `/delete-user` from the browser. A `hooks.before` in `auth-config.server.ts` makes
  the password required (Better Auth would accept a session under a day old alone). Deleting the user row cascades
  to user-owned rows; purchases are kept with `user_id` set null (Stripe holds the payment). `beforeDelete`
  (`deleteAccountLeftovers` in `app/lib/account.server.ts`) first removes the waitlist entry with the account's
  address and pending password resets. A new table holding personal data without a `user.id` foreign key needs a line there and in the privacy
  copy.

## Payments

- Products live in `app/lib/products.ts` (prices in cents). Checkout: `createCheckoutSession` in
  `app/lib/payments.server.ts`; the success page only reads the purchase, the webhook marks it paid.
- Every product needs a Stripe product tax code (`taxCode`, from https://docs.stripe.com/tax/tax-codes), sent as
  `product_data.tax_code`. With Managed Payments or Stripe Tax on, Checkout fails without one ("product tax code
  is missing"); with one, checkouts work whether or not they are on. Use `TAX_CODES.saasPersonal`
  (`txcd_10103000`, the example's) or `TAX_CODES.saasBusiness` (`txcd_10103001`, software bought for work), or
  another code that fits what the app sells. A product without one fails typecheck.
- Managed Payments (Stripe as merchant of record) is set explicitly on every Checkout Session
  (`managed_payments[enabled]`), on by default; a product sets `managedPayments: false` to opt out. Only digital,
  fully automated products qualify. With it on, Checkout refuses `automatic_tax`, `tax_id_collection`,
  `payment_method_types`, shipping and statement-descriptor options: don't add them.
- Checkout Sessions carry `metadata.appUrl`; the webhook ignores sessions whose `appUrl` isn't this app's
  `APP_URL`, because every app and environment on the Stripe account receives every event.
- The webhook verifies the signature on the raw body (`constructEventAsync`), records the event id in
  `stripe_event` in the same D1 batch as its effects, and ignores redeliveries. Effects are idempotent upserts that
  never downgrade a paid purchase. Put emails or API calls triggered by an event on a Queue keyed on the event id.
- Refunds revoke: a full refund (`charge.refunded`) moves the purchase to `refunded`, a lost dispute
  (`charge.dispute.closed`) to `charged_back`; both are final. They find the purchase by PaymentIntent and are
  recorded in `payment_revocation` first, so one that arrives before `checkout.session.completed` still applies.
  Partial refunds keep access. Gate what a purchase unlocks on `hasPaidPurchase` (status `paid` only).
- Local webhooks: Zach runs
  `stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,charge.refunded,charge.dispute.closed --forward-to localhost:5173/api/stripe/webhook`
  and pastes the printed `whsec_...` into `.dev.vars` as `STRIPE_WEBHOOK_SECRET`, with a test key
  (`sk_test_`/`rk_test_`) as `STRIPE_SECRET_KEY`. The Stripe CLI requires `--events`: the list is `WEBHOOK_EVENTS`
  in `app/lib/stripe-events.ts`, and `test/node/stripe-events.test.ts` keeps the docs in step
  with it. Test card: 4242 4242 4242 4242, any future date, any CVC.

## Configuration and secrets

- `wrangler.jsonc` has three environments: the top level is **local only**, plus `env.preview` and
  `env.production`. Bindings, `vars` and `secrets` are not inherited: repeat them in every environment. The build
  picks the environment from `CLOUDFLARE_ENV` (see the `deploy:*` scripts).
- `secrets.required` must list every secret the app reads: Wrangler loads only the listed names from `.dev.vars`.
  Add a new secret there (all three environments), to `.dev.vars.example` (name only), and to `parseConfig`. The two
  exceptions, optional secrets that must not block a deploy, are below.
- `app/lib/config.server.ts` validates the configuration on every request. A bad configuration makes the Worker
  answer 500 and log `config.invalid` with the setting's name (never its value).
- R2 (`FILES`) and Queues (`JOBS`) are stubbed, commented out, in `wrangler.jsonc`. Uncomment, create the resource
  (Zach), then `npm run typegen`. One Cron Trigger is on (`0 8 * * *`, the daily summary): add an app's jobs to
  `app/lib/jobs.server.ts`, and count the account's Cron Triggers first (5 on Workers Free).
- Two optional secrets are not in `secrets.required`, on purpose (Wrangler refuses to deploy while a required secret is
  unset): `SENTRY_DSN` (error reporting, off without it) and `MAINTENANCE_BANNER` (a notice on every page, set and
  removed with `wrangler secret put` / `delete`, no code deploy). Their types are in `app/env.d.ts`. Vars
  `SUPPORT_EMAIL` (Reply-To on every email, and the footer's Help address) and `EMAIL_DAILY_ALERT_AT` are in every
  environment. See [docs/ops/monitoring.md](docs/ops/monitoring.md).

## Landing-page stack

A new app starts as a landing page that tests demand, or as a small first version that people are invited into.
Four switches in `wrangler.jsonc` `vars` (every environment), validated by `parseConfig`:

- `WAITLIST_ENABLED` (`"true"` by default): the stack. The home page (`app/routes/home.tsx`) shows a waitlist form saved by
  `app/lib/waitlist.server.ts` (honeypot, validation, D1 rate limits per network and overall in
  `rate-limit.server.ts`, then Turnstile when configured); `workers/handler.ts` counts home page views by UTC day and
  `utm_source` (`page-views.server.ts`, `traffic.ts`), without cookies; `/admin` and `/admin/waitlist.csv` show
  both to the owner. Deployed, it needs the `ADMIN_EMAILS` and `TURNSTILE_SECRET_KEY` secrets and the
  `TURNSTILE_SITE_KEY` var. Off, the app doesn't read the Turnstile keys: drop `TURNSTILE_SECRET_KEY` from
  `secrets.required` too. Keep `ADMIN_EMAILS`: it names the owner for `/admin` (usage counts) and the alerts.
- `ACCESS_MODE` (`"open"` by default; replaced `PUBLIC_SIGNUP`, which `parseConfig` now refuses): who may create an
  account. `"open"`: anyone. `"closed"`: sign-up answers 404 (page and API). `"invite"`: sign-up needs a valid code
  from `/admin` (`app/lib/invites.server.ts`, table `invite`): Better Auth's `hooks.before` on `/sign-up/email`
  refuses a bad code before the email lookup, and `databaseHooks.user.create.before` claims one use atomically, so
  the browser can't skip either. Codes are 26 characters, stored as a SHA-256 hash, single- or multi-use (1 to
  100), expire (1 to 90 days), revocable, and guessed only at sign-up's rate limit. The link
  (`/sign-up?invite=<code>`) is shown once. "Create account" links show only while `"open"`. Existing accounts sign
  in in every mode. After the address is confirmed, every new account gets a welcome email (`welcomeEmail`). A
  landing page uses `"closed"`, a first version `"invite"`. The template's own preview is `"closed"`, which
  `npm run new-app` sets back to `"open"` in a new app.
- `CHECKOUT_ENABLED` (`"true"` by default): off, the dashboard hides and refuses checkout. A landing page and a
  first version turn it off.
- `EARLY_ACCESS_BANNER` (`"false"` by default): on, every page carries a quiet notice that accounts are free early
  access (`EarlyAccessBanner`, `app/components/site-notices.tsx`, under the maintenance banner). Early access means
  free, invite-only accounts on preview: `ACCESS_MODE` `"invite"`, `CHECKOUT_ENABLED` `"false"` and the banner on,
  in `env.preview` only. It isn't
  a launch (Zach, 2026-12-18, autonomy PR #155).
- Invite codes stay out of logs and `Referer` headers: request logs and Sentry carry the path only, never the query
  string, and `/sign-up` sends `<meta name="referrer" content="no-referrer">`. `/admin` shows each new link once, with
  a copy button (only the hash is stored). `test/workers/early-access.test.tsx` holds both.
- `/admin`: `requireAdmin` (`app/lib/admin.server.ts`) in every loader AND action: signed in with a confirmed
  address listed in `ADMIN_EMAILS`; anyone else gets 404. It always shows usage counts (`usageCounts`, `app/lib/usage.server.ts`), the invites
  while sign-up is by invite, and the waitlist while the stack is on. Deployed, `ADMIN_EMAILS` is required while the
  stack is on or sign-up is by invite; when set it must be addresses, whatever the switches. The owner's account
  comes from `npm run admin:create` in every mode: sign-up makes no account for an address in `ADMIN_EMAILS`, and
  answers as it does for an address that already has one. The CSV export defuses cells that spreadsheets would
  run as formulas.
- Usage counts, the pass mark's instrument: accounts, confirmed accounts, accounts active today and in the last 7
  and 30 days, accounts by active days (0, 1, 2–4, 5–9, 10+), and rows and accounts-with-rows per table in
  `USER_OWNED_TABLES`. Counts only: no emails, names, row content or per-user figures. An active day is a UTC day on
  which an account loaded a page signed in (`getOptionalUser` → `noteActiveDay`, `app/lib/activity.server.ts`): one
  `user_activity` row per user with the count and the last day counted, written in the background at most once per
  user per day per isolate. It is in the account export, deleted with the account, and named in the privacy copy.
- The privacy note on the home page promises what the code stores: change them together. Replace the template copy
  (`WAITLIST_QUESTION` in `app/lib/waitlist.ts`, the home page text) before a page goes out. Keep the "who runs this"
  line under the form (`app/components/who-runs-this.tsx`): every test page carries it.
- Traffic sources (`app/lib/traffic.ts`): `ads`, plus the channels of the lab's tracked links
  (`autoshed.app/go/<channel>/<campaign>`): `direct-note`, `host`, `group`, `intro`, `social`. Any other
  `utm_source` is `other`, none is `none`. The column is plain text, so adding a source needs no migration.
- Tests run with every switch on and `ACCESS_MODE` `"open"` (`vitest.config.ts`); `test/workers/landing.test.ts`
  and `test/workers/access-mode.test.ts` change them.

## Security and operations

- CSP: `app/lib/security-headers.server.ts`. Documents get a per-request nonce; scripts never get `'unsafe-inline'`
  or `'unsafe-eval'`. A new third-party origin goes into the one matching directive there. Static files get their
  headers from `public/_headers`.
- `/healthz` checks D1 and that every file in `migrations/` is applied (503 naming the missing ones), and reports
  the git commit the Worker was built from. Logs are JSON objects via `log.info("event.name", { fields })` (`app/lib/log.server.ts`);
  never log secrets, tokens, cookies or URLs with query strings.
- Errors go through `reportError` (`app/lib/observability.server.ts`), which logs 4xx route responses as
  `http.not_found` (info) or `http.client_error` (warn) and everything else as `error.unhandled`, sends those to
  Sentry when `SENTRY_DSN` is set (`app/lib/sentry.server.ts`: no headers, cookies, bodies or user fields, and every
  string scrubbed of addresses and tokens), and emails an alert to `ADMIN_EMAILS` at most hourly per route.
- Operations alerts (`app/lib/alerts.server.ts`, recorded in `ops_failure`): server errors, failed email sends and
  failed cron runs; a daily email counter (`email_send_count`) that warns at `EMAIL_DAILY_ALERT_AT`; a daily summary
  from the cron. No personal data or error messages in them. Send user mail through `getMailer`
  (`app/lib/mailer.server.ts`) so it is counted. A new job step gets a label and hint in `alerts.server.ts`.
- CI deploys the preview: the `deploy preview` job in `.github/workflows/ci.yml` runs after the other five jobs pass on a
  push to `main` (never a pull request or a fork, and nothing that reaches production), with the repository secret
  `CLOUDFLARE_API_TOKEN`. Without the secret it passes with a notice. It migrates, deploys through `check-deploy.ts`,
  smoke tests `env.preview.vars.APP_URL` and checks `/healthz`'s commit; deploys queue, never cancel. The token
  reaches only the Wrangler steps. `test/node/ci-workflow.test.ts` holds these properties. Zach still deploys
  production. See [docs/deploy.md](docs/deploy.md), step 8a.
- CI's lint job runs `node scripts/check-migrations.ts`: a migration that drops, renames, or adds a `NOT NULL` column
  without a default fails unless it carries a `-- migration-guard: <why it is safe>` line, because a rollback keeps
  the newer schema.

## Tests

- Workers tests use fake keys defined in `vitest.config.ts`, never real ones, and stub outbound `fetch` (Stripe).
  Mail goes to a stand-in `MAIL` binding. Helpers in `test/workers/helpers.ts`: `createSignedInUser`,
  `createAppContext`, `routeArgs`, `post`.
- Storage is isolated per test file, not per test: use unique emails and ids within a file.
- Write fake Stripe-looking values from parts (`["sk", "test", "x"].join("_")`) so secret scanners stay quiet.
- Property tests (`*.property.test.ts`, fast-check) cover Stripe webhook redelivery and ordering, `ownedBy` scoping
  and the CSV export. They run from a fixed seed with `npm test`; what each one holds, and how to replay a failure
  from its seed, is in [docs/property-tests.md](docs/property-tests.md).
- `npm run mutation` runs Stryker on the landing-page stack (`stryker.config.json`, about 20 minutes, not in CI).
  Results and the survivors left on purpose: [docs/mutation-testing.md](docs/mutation-testing.md).

## End-to-end tests

`npm run e2e` (`npm.cmd run e2e` on Windows) runs the critical journeys in Chromium with Playwright, at phone width
(375 px), plus one desktop run of sign-up and worst-case. One command: it builds the app, starts it twice (ports 5181 open mode and
5182 invite mode) with a fresh local D1 each under `.e2e/`, and stops everything at the end. It needs no login, no
`.dev.vars`, no network and no other service. CI runs it as the `e2e` job. Once per computer, download the browser
first: `npx playwright install chromium`.

**Don't change an end-to-end test to make it pass; ask the main session.** A failing journey means the app no longer
does what a user was promised, until the main session says the promise changed.

Journeys are in `e2e/journeys/open/` and `e2e/journeys/invite/` (one file each: sign-up, sign-in, waitlist, checkout,
export, delete-account, worst-case, invite). The harness is `e2e/fixtures.ts` and `e2e/harness/`.

- **Nothing leaves the computer.** The build uses a test-only Worker entry (`e2e/harness/worker.ts`, through
  `vite.e2e.config.ts`) that sends the Worker's calls to Stripe, Turnstile and mail to a local stand-in
  (`e2e/harness/fakes.ts`) and refuses every other host. It works only when `APP_ENV` is `local` and the stand-in is on
  this computer; `test/workers/e2e-harness.test.ts` and `test/node/e2e-harness.test.ts` hold that, and that no deploy
  can include it. In the browser, Playwright answers the Stripe Checkout page and the Turnstile script and fails the
  test if a page tries any other outside address. App code is unchanged: no test-only route or switch.
- **Seeding.** Every test makes its own account through the real sign-up form's endpoint and the captured
  confirmation email (`accounts.create`, `accounts.createSignedIn`), with a random email, so tests run in parallel and
  share nothing. Each test also sends its own client address, so sign-in rate limits never cross tests. The only
  shared rows are the owner account (`accounts.signInAsAdmin`) and, in invite mode, a seed invite code, both inserted
  before the server starts (`e2e/harness/start.ts`).
- **Email.** `mail.waitFor(address, subject)` reads what the app sent from the local capture; `mail.linkIn(email)` is
  its link.
- **Stripe.** "Buy" lands on a fake Checkout page with Pay and Cancel. Pay delivers `checkout.session.completed` to
  the app's real webhook route, signed with Stripe's own test-signature helper, then returns to the success URL.
- **Turnstile.** Cloudflare's published always-pass test keys, set only for this run. Wait for `TURNSTILE_PASSED`
  before submitting a form that has the widget.
- **The database.** `queryDb(app, "select …")` reads the run's local D1, for a fact no page shows. Reads only.

To add a journey:

1. Write what the user sees at each point (headings, messages, amounts) and get the list agreed.
2. Add `e2e/journeys/<open|invite>/<name>.spec.ts`. Import `test` and `expect` from `e2e/fixtures.ts`, never from
   `@playwright/test`. One `test.step` per thing the user does, named so a failure reads as a sentence, and a message
   on any `expect` whose locator doesn't explain itself.
3. Find elements as a user does: `getByRole`, `getByLabel`, `getByText`. Never a CSS class or a test id. Never a
   fixed wait: assert what should appear and let Playwright wait for it.
4. Run it (`npx playwright test <name>` after one `npm run e2e` has built the app), then break the app on purpose
   (comment out the line the journey depends on), run `npm run e2e`, and check the failure names the step and what
   was expected. Put the break in the PR body and revert it.
5. A new outside service needs a stand-in in `e2e/harness/fakes.ts` and its host in `e2e/harness/outbound.ts`.

**Worst-case data.** `worst-case.spec.ts` fills the dashboard and account page with hard but plausible values (a long
unbroken address, right-to-left and emoji names, long compounds and URLs: `e2e/harness/worst-case.ts`, taken from
[docs/worst-case-values.md](docs/worst-case-values.md), copied from gstack under MIT) and looks at each list empty,
with one row and with many. `findOverflow(page)` names what sticks out at 375 px; a new main screen gets a step there.

No retries are configured: a test that fails once has failed. On failure the trace is in `.e2e/results/`
(`npx playwright show-trace <path>`), and the servers' logs are `.e2e/open.log` and `.e2e/invite.log`.

## Rules

- **Secrets**: never read, print or commit `.dev.vars`, `.env` or any real key. Zach pastes every real secret
  himself (`.dev.vars`, `wrangler secret put`). The repo is public: commit nothing secret, not even test keys.
- **Security findings**: when a change fixes or reveals a security problem, its details (path, line, how to trigger
  it) go in a note in the private repo `gebs2180/autoshed-private`, named in your report to the main session. The PR
  title, body and commit message say only "security fix, details recorded privately" until the fix is deployed;
  then the main session may add the details to the PR. (Zach, 2026-12-20)
- **Live keys**: never add a live Stripe key (`sk_live_`/`rk_live_`) or set `STRIPE_ALLOW_LIVE_KEYS` to `"true"`.
  Only Zach does that, in production, at launch. The app refuses live keys otherwise.
- **Trademarks**: no Pokémon names, logos or card art (or any other company's) in code, copy, images or test data
  without Zach's written legal OK. CI's lint job runs `node scripts/check-banned-terms.ts`, which fails on the
  terms in `scripts/banned-terms.json` in file names, code, assets, tests and docs. Changing that list or its
  allowlist is Zach's call.
- **Accounts and servers**: make no changes to Zach's Cloudflare, Stripe, Resend or GitHub settings. Personal
  accounts only, nothing from an employer.
- **Sign-in and users' data**: changing who can sign in or act as whom (the auth model, roles, owner scoping) and any
  destructive change to a database that holds real users' data are Zach's calls. A session that needs one stops and
  asks the Autoshed main session. (Zach, 2026-12-20)
- **Deny rules**: `.claude/settings.json` stops Claude Code from reading `.env*` and `.dev.vars*` (not the `.example`
  files) and from running commands that deploy, roll back, change secrets, write to or export remote D1, write to R2
  or KV (local too) or Queues, migrate or create accounts on preview or production, change the Stripe account, or
  discard work, force-push or change GitHub settings; each rule is written for Bash and for PowerShell. They match
  command text only: `sh -c`, scripts, `npx --yes wrangler`, `npm exec`, `git -C`, full binary paths, `Get-Content`
  and other tools get past them, so the rules above still apply. Rules load when a session starts. Changing the file
  is Zach's edit (sessions are denied it). `/code-review` follows `REVIEW.md`. (Zach, 2026-12-17)
- **Owner-only files**: a pull request that touches a file on `.github/owner-paths.json` fails the `owner-paths`
  check until Zach has read it and added the label `owner-approved`. The list: `.claude/**`, `.github/**`,
  `REVIEW.md`, every `AGENTS.md` and `CLAUDE.md` (in any folder, in any letter case), `scripts/check-*.ts`,
  `scripts/lib/is-main.ts`, `scripts/banned-terms.json`, the two tests that hold the workflows and this gate,
  `stryker.config.json`; deleting or renaming a journey under `e2e/journeys/` or a
  migration; and any migration that drops, renames or adds a `NOT NULL` column without a default, with or without a
  `-- migration-guard:` line. Adding the label is Zach's and nobody else's: a session never adds, removes or
  recreates it, and when its PR needs it, it says so in its report and waits. The mark covers the commits it was
  given to: a new commit removes it. The check runs from `main`'s copy
  (`.github/workflows/owner-paths.yml`, `scripts/check-owner-paths.ts`), so a pull request can't change how it is
  judged. Keep such changes in a PR of their own where you can, so ordinary work doesn't wait.
  [docs/deploy.md](docs/deploy.md), "Owner-only files". (Zach, 2026-12-20)
- **Git**: never push to `main`. Branch, open a PR with `--body-file`, turn on auto-merge
  (`gh pr merge <n> --merge --auto`). Run `/code-review` on the diff before committing: high for auth, money and
  security changes.
- **Dependencies**: exact versions only (`.npmrc` has `save-exact`). A new package with an install script needs an
  entry in `allowScripts` in `package.json`; add one only when the script is needed.
- **Line endings**: LF (`.gitattributes`). On Windows, write files with an editor or tool that keeps LF.

## Known pitfalls

- Port 5173 must be free: `APP_URL` and Better Auth's trusted origin are `http://localhost:5173`.
- First load after installing may show "504 Outdated Optimize Dep" in dev: reload.
- `npm run typegen` after changing `wrangler.jsonc` or adding a route, or types go stale.
- The top-level Wrangler environment refuses to serve on a non-localhost hostname. Never deploy it: always deploy
  with `npm run deploy:preview` or `npm run deploy:production`.
- The deploy scripts refuse anything but a clean `main` that matches `origin/main` (`scripts/check-deploy.ts`): a
  deploy from a stale checkout once left a merged fix off the preview. Check `/healthz`'s `commit` after a deploy.
- `wrangler d1 migrations apply` for preview or production changes a server: Zach runs it for production, CI for
  preview after each merge. Sessions never run either.
- A merge to `main` deploys the preview once the repository has `CLOUDFLARE_API_TOKEN`: a migration merges and goes
  live together, so keep migrations additive. A red `deploy preview` job means the preview may be half-updated: read
  its log (docs/deploy.md, step 8a).
- Stripe's package prints sourcemap warnings under Vite; `vitest.config.ts` filters them.

## Start a new app

1. Zach creates the repository from this template on GitHub and clones it.
2. `npm install`, then `npm run new-app -- <slug> "<Display name>" "<One-line description>"`. The slug names the
   Worker, its databases (`<slug>-preview`, `<slug>-production`) and its preview host, `<slug>.autoshed.app`. The
   script also renames the app in this file, `README.md`, `DESIGN.md` and `docs/deploy.md`.
3. `npm run setup`, `npm run dev`, and check sign-up, the emailed link (in the terminal) and the dashboard. Commit
   the renamed files.
4. Give the app its identity: accent color and voice in `DESIGN.md` and `app/app.css` together (the design-token
   test keeps them in step), and `/impeccable init` for `PRODUCT.md` if you use Impeccable.
5. Deploy the preview by following [docs/deploy.md](docs/deploy.md): exact PowerShell commands for the database,
   the Stripe webhook endpoint (`<APP_URL>/api/stripe/webhook`, events `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
   `checkout.session.expired`, `charge.refunded`, `charge.dispute.closed`), Managed Payments on in test mode,
   the secrets, the deploy and the smoke test. Zach runs every step that changes Cloudflare or Stripe. Email needs no
   step: the `MAIL` binding already names the app.
6. Production follows the same steps with `--env production` and the `:production` scripts, after setting its
   database id and `APP_URL` in `wrangler.jsonc` (and `routes` for its host). Live Stripe keys and
   `STRIPE_ALLOW_LIVE_KEYS: "true"` come last, from Zach, at launch.
7. Zach adds a ruleset on `main` that requires the CI jobs `typecheck`, `lint`, `test`, `build` and `e2e` and the
   `owner-paths` check, and creates the `owner-approved` label ([docs/deploy.md](docs/deploy.md), "Owner-only
   files"). Then he runs
   `node scripts/check-repo.mjs <repo>` in `C:\Users\chief\projects\autonomy` and fixes what it lists (auto-merge
   allowed, head branches deleted on merge, the required checks, force pushes and deletion blocked). It only reads.
8. An app that is dropped gets torn down: [docs/deploy.md](docs/deploy.md), "Tear down".

## Decisions

- Stack: React Router on Workers, React + shadcn/ui + Tailwind, D1 through Drizzle, Better Auth, R2/Queues/Cron,
  Stripe test mode; apps outgrowing D1 move to Postgres through Hyperdrive. Rejected: Next.js via OpenNext,
  Vercel, a Spring Boot service per app. (Zach, 2026-12-04)
- No Pokémon names, logos or card art without Zach's legal OK. (Zach, 2026-12-04)
- React Router v8, the successor to v7, as `create-cloudflare` installs it. (Zach, 2026-12-04)
- Auth guards in every protected loader AND action (`requireUser`), enforced by `test/workers/auth-guards.test.ts`.
  (Zach, 2026-12-04)
- User-owned tables are read and written through `ownedBy` and listed in `USER_OWNED_TABLES`, enforced by
  `test/workers/data-isolation.test.ts` (app-first review, section 5, row 1). (Session, 2026-12-18, under the
  Autonomy main session's 2026-12-18 decision)
- Auth forms call Better Auth from the browser, so its origin checks and rate limits apply. (Zach, 2026-12-04)
- Rate limit counters live in D1, because Workers isolates share no memory. (Zach, 2026-12-04)
- Minimum password length 15 (maximum 128), following NIST SP 800-63B rev. 4 for passwords used as the only
  factor. (Zach, 2026-12-04)
- Configuration validated on every request (`config.invalid`, 500), and the live-key double gate: live Stripe keys
  are refused unless `STRIPE_ALLOW_LIVE_KEYS` is `"true"`. (Zach, 2026-12-04)
- Stripe webhook idempotency through `stripe_event` (recorded in the same D1 batch as the effects), upserts that
  never downgrade a paid purchase, and `metadata.appUrl` to ignore other apps' and environments' sessions.
  (Zach, 2026-12-04)
- Stripe Managed Payments for every digital app that takes real payments, set explicitly on each Checkout Session,
  on by default, with tax code `txcd_10103000` (personal) or `txcd_10103001` (business); a full refund or a lost
  dispute revokes the purchase. (Zach, 2026-12-05)
- shadcn/ui `radix-vega` style, Atkinson Hyperlegible Next, and dark mode that follows the system setting.
  (Zach, 2026-12-04)
- Tests in workerd through `@cloudflare/vitest-plugin`; exact version pins, with install scripts allowed only
  through `allowScripts`; Dependabot with a 3-day cooldown. (Zach, 2026-12-04)
  Its minor and patch PRs auto-merge once every required check passes (`.github/workflows/dependabot-automerge.yml`); majors wait
  for a person. (Zach, 2026-12-20)
- `secrets.required` lists every secret in all three Wrangler environments. (Zach, 2026-12-04) Except `SENTRY_DSN` and
  `MAINTENANCE_BANNER`, which are optional and must not block a deploy. (Session, 2026-12-15)
- Ops kit from the 2026-12-14 operations review: Sentry through `@sentry/cloudflare` behind `SENTRY_DSN`, with all
  data collection off and events scrubbed; `Reply-To: SUPPORT_EMAIL`; the maintenance banner as a secret so it needs
  no code deploy; email alerts, counter and daily summary on the app's own Resend; the CI migration guard. Which
  Sentry account and the support promise are Zach's (queue G2, G3). (Session, 2026-12-15)
- Email goes through the lab's one mail Worker, `autoshed-mail` (`gebs2180/autonomy`), over a service binding, and no
  longer through a Resend key of the app's own: a new app sends email with no manual step. Deployed, the binding is
  required and `EMAIL_FROM` must be at exactly `autoshed.app`. (Zach, 2026-12-21)
- `ACCESS_MODE` (`open`, `invite`, `closed`) replaces `PUBLIC_SIGNUP`, with invite codes checked inside Better Auth
  and made in `/admin`, and a welcome email after verification (app-first review, section 5, row 2). The template
  default stays `"open"`; each app's mode is Zach's call. (Session, 2026-12-18)
- `/admin` exists for whoever `ADMIN_EMAILS` lists, whatever the switches, and always shows usage counts; an active
  day is a UTC day with a signed-in page load, kept as a count per user (app-first review, section 5, row 5).
  (Session, 2026-12-19)
- Held majors: TypeScript 7 until typescript-eslint supports it, ESLint 10 until eslint-plugin-jsx-a11y does, and
  `@types/node` follows the Node runtime major (24). (Zach, 2026-12-04)
- CI deploys the preview after every merge to `main`, with one long-lived Cloudflare API token per app repository
  (Workers Scripts and D1 Edit on the lab account, Workers Routes Edit on `autoshed.app`) as a GitHub Actions secret
  that Zach creates and stores; production stays manual. Autonomy `docs/decisions.md`, "Fewer manual steps for Zach
  until the builder agent runs", PR #149, item 2. (Zach, 2026-12-18)
- Claude Code deny rules in `.claude/settings.json` for anything that can't be undone, and a `REVIEW.md` for
  `/code-review`, from Anthropic's post "Rethinking Claude Code best practices" (2026-12-16). (Zach, 2026-12-17) Beyond
  the autonomy repo's set, the rules also deny `wrangler d1 export --remote` (it copies customers' data to disk) and
  `stripe trigger` (its events reach every app on the Stripe account). (Session, 2026-12-17)
