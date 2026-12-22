# App Template

The golden template every Autonomous App Lab app starts from: a server-rendered React app on Cloudflare Workers
with accounts, a database and payments wired up, tested and locked down. The plan and decisions live in
[gebs2180/autonomy](https://github.com/gebs2180/autonomy).

- **Web**: React Router 8 (framework mode) on Cloudflare Workers, React 19, TypeScript (strict), Vite
- **UI**: shadcn/ui and Tailwind CSS, designed in [DESIGN.md](DESIGN.md), WCAG 2.2 AA
- **Data**: Cloudflare D1 through Drizzle ORM, with migrations
- **Accounts**: Better Auth (email and password, email verification, password reset), email through Resend
- **Payments**: Stripe Checkout in test mode, with a signed, idempotent webhook
- **Ops**: `/healthz`, strict security headers (nonce-based CSP, HSTS), JSON logs, CI and Dependabot

Working on the code? Start with [AGENTS.md](AGENTS.md): commands, how to add tables and pages, the rules, and the
new-app checklist.

## Run it locally

Needs Node 24 (see `.nvmrc`). On Windows, use `npm.cmd` in PowerShell.

```sh
npm install
npm run setup      # .dev.vars with a generated auth secret, plus the local database
npm run dev        # http://localhost:5173
```

Sign up, then open the confirmation link that the dev server prints in its terminal (no email is sent until
`RESEND_API_KEY` is set). Or run `npm run db:seed` for a ready-made demo account.

The home page starts as a landing page with a waitlist (the landing-page stack, `WAITLIST_ENABLED` in
`wrangler.jsonc`; see "Landing-page stack" in [AGENTS.md](AGENTS.md)). To open `/admin` locally, put an
address in `ADMIN_EMAILS` in `.dev.vars` and run `npm run admin:create -- --local` for its account. A demand test can
also show plans with a disclosed "Choose plan" click and read its results against the test plan's pass mark:
[docs/landing-page.md](docs/landing-page.md).

### Optional: Stripe test checkout and real email

Add these to `.dev.vars` yourself (never commit them):

| Name                    | Value                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `STRIPE_SECRET_KEY`     | A Stripe **test** secret key (`sk_test_...`) or restricted test key (`rk_test_...`) |
| `STRIPE_WEBHOOK_SECRET` | The `whsec_...` that the `stripe listen` command below prints                       |
| `RESEND_API_KEY`        | A Resend API key; leave empty to keep printing emails in the terminal               |

Forward webhooks with the Stripe CLI (it requires `--events`; these are the events the webhook handles):

```sh
stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,charge.refunded,charge.dispute.closed --forward-to localhost:5173/api/stripe/webhook
```

Restart `npm run dev` after editing `.dev.vars`. Live Stripe keys are refused outside production.

## Scripts

| Script                                          | Purpose                                                |
| ----------------------------------------------- | ------------------------------------------------------ |
| `dev`, `build`, `preview`                       | Develop, build, serve the build locally                |
| `typecheck`, `lint`, `format`, `test`           | Quality checks (CI runs typecheck, lint, test, build)  |
| `smoke -- <url>`                                | Read-only checks against a running app                 |
| `results -- --local --signups <n> --clicks <n>` | A test page's counts against its pass mark (read-only) |
| `e2e`                                           | The critical journeys in a browser, all local (CI too) |
| `db:generate`, `db:migrate:local`, `db:seed`    | Database changes and local data                        |
| `db:migrate:preview`, `db:migrate:production`   | Apply migrations remotely (Zach)                       |
| `deploy:preview`, `deploy:production`           | Build for the environment and deploy (Zach)            |
| `new-app -- <slug> "<Name>" "<description>"`    | Rename a fresh copy into a new app                     |

## Environments

`wrangler.jsonc` defines local (top level), `preview` and `production`. Each deployed environment has its own D1
database and secrets (`BETTER_AUTH_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RESEND_API_KEY`, and
`ADMIN_EMAILS` and `TURNSTILE_SECRET_KEY` while the landing-page stack is on), set with
`npx wrangler secret put <NAME> --env <environment>`. The Worker validates its configuration on every request
and refuses to serve with a missing secret, a placeholder value or a live Stripe key outside production.

The preview's address is https://template.autoshed.app. [docs/deploy.md](docs/deploy.md) is the runbook for deploying
it and tearing it down.
