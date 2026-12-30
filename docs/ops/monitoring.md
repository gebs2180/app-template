# Monitoring and switches: App Template

What tells Zach that App Template is broken, and the switches he can flip without a code change. Incidents and what to
do about them are in [runbook.md](runbook.md); deploys in [../deploy.md](../deploy.md). Commands are PowerShell, run in
this app's clone. Every one changes the live Worker or an account: Zach runs them, sessions don't.

## What reports what

| Signal                     | Catches                                                                                         | Needs                                           | Where it's built                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------ |
| `error.unhandled` log line | Every 5xx and unhandled exception, with a request ID                                            | Nothing (Workers Logs, 7 days)                  | `app/lib/observability.server.ts`                |
| Sentry                     | The same errors, grouped, with an email per new issue                                           | `SENTRY_DSN` secret, a Sentry project           | `app/lib/sentry.server.ts`                       |
| Failure alert email        | A server error on a route, a failed email send, a failed cron run                               | `ADMIN_EMAILS`, the mail Worker working         | `app/lib/alerts.server.ts`                       |
| Email quota warning        | This app passing `EMAIL_DAILY_ALERT_AT` sends since midnight UTC                                | `ADMIN_EMAILS`                                  | `app/lib/alerts.server.ts`                       |
| Daily summary, 08:00 UTC   | Failures, emails sent, new accounts and joins; **its absence** means the Worker or cron stopped | `ADMIN_EMAILS`, the cron in `wrangler.jsonc`    | `app/lib/jobs.server.ts`, `workers/scheduled.ts` |
| Outside health check       | A Worker that can't start, a missing migration, deploy drift                                    | Nothing (GitHub Actions in `gebs2180/autonomy`) | `autonomy`, not this repo                        |
| Migration guard (CI)       | A migration that would break `wrangler rollback`                                                | Nothing                                         | `scripts/check-migrations.ts`                    |
| Own hosts (CI)             | A route, `APP_URL` or Worker name that belongs to another app                                   | Nothing                                         | `scripts/check-own-hosts.ts`                     |

The alert emails go out through the shared mail Worker too, so they can't report it being down, over a limit or left
with a refused Resend key, or this Worker failing to start. Sentry and the outside check cover those: the outside check
fails when Resend refuses the mail Worker's key. Alerts carry where it failed (a route like `POST /sign-up`), the
error's class and the time: never an address or an error message.

## Sentry

Off until the Worker has a `SENTRY_DSN` secret: without one, the SDK is never started and nothing is sent. With one,
every 5xx and unhandled exception is sent with the request's method and path only. The SDK collects no headers,
cookies, query strings, bodies, user fields, local variables or source lines, sends no breadcrumbs or tracing, and
every string is scrubbed of email addresses, keys and tokens before it leaves (tested in `test/workers/sentry.test.ts`).
Sentry is then a processor of error data: name it on the privacy page.

`SENTRY_DSN` is deliberately not in `secrets.required` in `wrangler.jsonc`: Wrangler refuses to deploy while a
required secret is unset, and the app has to deploy before a DSN exists.

Turn it on (Zach, once the Sentry project exists; it prompts for the DSN, which Sentry shows under Project
Settings > Client Keys):

```powershell
npx.cmd wrangler secret put SENTRY_DSN --env preview
```

Then in Sentry: an alert rule "a new issue is created → email", and the Sentry mobile app or an inbox that reaches the
phone. Turn it off:

```powershell
npx.cmd wrangler secret delete SENTRY_DSN --env preview
```

Locally Sentry stays off (`.dev.vars` doesn't load `SENTRY_DSN`).

## Maintenance banner

A line of plain text at the top of every page, for an outage or planned work. It is a secret, not a `wrangler.jsonc`
var, so it changes with one command and no code deploy (a var would need a merged PR and a deploy from a clean `main`).
Text past 300 characters is cut (never an error). On (it prompts for the text):

```powershell
npx.cmd wrangler secret put MAINTENANCE_BANNER --env preview
```

Off:

```powershell
npx.cmd wrangler secret delete MAINTENANCE_BANNER --env preview
```

Either takes effect in a few seconds, as a new version of the Worker with the same code.

## Support address

`SUPPORT_EMAIL` in `wrangler.jsonc` `vars` (default `support@autoshed.app`) is the `Reply-To` on every email the app
sends and the "Help" address in the page footer. Mail to it is dropped until `autoshed.app` has an Email Routing rule
for it (Cloudflare > `autoshed.app` > Email > Email Routing > Routing rules), so that rule comes before the first deploy
that carries it. `""` turns both off. Changing it is a PR and a deploy.

## Email counter

Each email that goes out adds one to `email_send_count` for the UTC day, alerts included. When the count reaches
`EMAIL_DAILY_ALERT_AT` (`wrangler.jsonc` `vars`, default 40) the alert addresses get one warning that day. Keep it
below 50: the shared mail Worker sends at most 50 a day for one app and 90 for all apps, and refuses the rest, warnings
included. It counts an app's preview and production as one, so with both live this count, one environment's own, runs
lower than the mail Worker's.

A refused send isn't retried. It is reported as an `email` failure with the mail Worker's reason, each at most once an
hour: `HTTP 429 app_limit` and `HTTP 429 total_limit` are the two limits, `HTTP 503 unreachable` means the mail Worker
didn't answer. [runbook.md](runbook.md#3-email-not-arriving) lists the rest.

## Alerts and the daily summary

Both go to `ADMIN_EMAILS` (a secret), also when `WAITLIST_ENABLED` is off: keep the secret set for alerts even when
`/admin` is closed. With it empty, alerts are only logged. A failure is emailed at most once an hour per source and
route, and at most 10 failures an hour are emailed in all. At most 15 failure emails go out per UTC day, counting each
address in `ADMIN_EMAILS`, so alerts can't use up the app's 50 emails a day. Every failure is recorded in `ops_failure`
(kept 7 days) and counted in the next summary.

The summary runs on the Cron Trigger `0 8 * * *`. The template's own preview has it off (`"crons": []`), so its slot
goes to an app; an app turns it on for its preview in `wrangler.jsonc`. Cron Triggers are limited per account (5 on
Workers Free), each environment's schedules counted separately: check the count before adding one. Locally, with
`npm run dev` running, open `http://localhost:5173/cdn-cgi/handler/scheduled?cron=0+8+*+*+*`.

## Migration guard

CI's lint job runs `node scripts/check-migrations.ts`, which fails on a migration that drops a table or column,
renames anything, deletes or rewrites rows, adds a trigger, or adds a `NOT NULL` column without a default:
`wrangler rollback` swaps the code back but not the database, and the older code must still work. When such a migration
is safe (expand first, deploy, contract in a later migration), add a line `-- migration-guard: <why it is safe>` to it.

## Switches that need a paid plan or a new account (not built)

- **Cloudflare notifications for Worker errors or usage**: not offered on Workers Free. Workers Paid ($5 a month) adds
  usage notifications and budget alerts. Zach's decision.
- **Resend usage alerts**: none on the free plan.
- **Sentry uptime monitor** (one on the free plan): needs the Sentry account; point it at `/healthz`.
- **A pager** (a phone call or push for an outage): needs a service such as Sentry's mobile app or a paging product.
