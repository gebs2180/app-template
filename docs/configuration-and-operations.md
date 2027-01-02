# Configuration, security and operations

How settings, secrets, headers, logs and alerts work.
The rules that always apply are in [AGENTS.md](../AGENTS.md). If this file contradicts it, AGENTS.md wins: report it.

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
  environment. See [docs/ops/monitoring.md](ops/monitoring.md).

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
  production. See [docs/deploy.md](deploy.md), step 8a.
- CI's lint job runs `node scripts/check-migrations.ts`: a migration that drops, renames, deletes or rewrites rows,
  adds a trigger, or adds a `NOT NULL` column without a default fails unless it carries a
  `-- migration-guard: <why it is safe>` line, because a rollback keeps the newer schema.
- It also runs `node scripts/check-own-hosts.ts`: every route, `APP_URL` and Worker name in `wrangler.jsonc` must be on
  this app's own list, `scripts/own-hosts.json`. A new host goes on the list in the same pull request, which then needs
  the owner's label.
