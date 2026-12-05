# Deploying the preview

A runbook for the first deploy of the template's `preview` environment to **https://template.autoshed.app**, from
Windows PowerShell in the repository root. New apps follow the same steps with their own slug and host (see
"Start a new app" in [CLAUDE.md](../CLAUDE.md)).

Steps marked **Zach** change Cloudflare, Stripe or Resend. Only Zach runs them, in his own shell. Secrets never go
into a chat, a file in the repository or a commit: each one is typed or piped straight into `wrangler secret put`.
The other steps only read.

Every `wrangler` command below passes `--config wrangler.jsonc`. After a build, Wrangler otherwise picks up the
built config in `build/server/` (through `.wrangler/deploy/config.json`) instead of the source file.

What is already in place (Zach, 2026-12-04): the lab Cloudflare account with `autoshed.app` (proxied wildcard `*`
AAAA `100::`, DNSSEC, Full (strict) TLS), a deploy API token for that account, and the Autoshed Stripe account.

## 0. Prerequisites

- Node 24 and `npm.cmd ci` done; `main` checked out and up to date (`git switch main; git pull`).
- `wrangler.jsonc` `env.preview` already serves `template.autoshed.app` as a Workers Custom Domain. On deploy,
  Cloudflare creates an explicit DNS record and a certificate for that host. The explicit record is more
  specific than the wildcard `*` record, so it takes over this one host and the wildcard keeps serving the rest.
  The only conflict Cloudflare documents is an existing **CNAME** for the same host. If one exists, delete it first.

## 1. Sign in to the lab account (Zach)

Use one of these:

```powershell
npx.cmd wrangler login
```

Or put the deploy API token in this shell only (it isn't saved anywhere). Paste it at the prompt:

```powershell
$env:CLOUDFLARE_API_TOKEN = [System.Net.NetworkCredential]::new("", (Read-Host -AsSecureString "Cloudflare API token")).Password
```

Then check which account you are in (read-only):

```powershell
npx.cmd wrangler whoami
```

The output must show the **lab** account (not Rawmark's or Combpatible's). Its **Account ID** goes into
`wrangler.jsonc` as `account_id` in `env.preview` and `env.production`, replacing `REPLACE_WITH_LAB_ACCOUNT_ID`.
It isn't a secret: paste it into the build session, which commits it.

`wrangler login` can create Custom Domains. If you deploy with the API token and step 7 fails with an
authentication error on the domain, the token is missing a permission for Custom Domains. Run
`npx.cmd wrangler login` and deploy again.

## 2. Create the preview database (Zach)

```powershell
npx.cmd wrangler d1 create app-template-preview
```

If Wrangler offers to add the database to the config, answer **No**. Copy the printed `database_id` (a UUID, not
a secret). It replaces `REPLACE_WITH_PREVIEW_DATABASE_ID` in `env.preview.d1_databases`. Paste it into the build
session, which commits it with the account id through a small PR. Wait for that PR to merge, then
`git switch main; git pull` before step 3.

## 3. Apply the migrations (Zach)

```powershell
npm.cmd run db:migrate:preview
```

This runs `wrangler d1 migrations apply DB --remote --env preview --config wrangler.jsonc` and asks before it
applies anything. Check that it lists every file in `migrations/`, then confirm.

## 4. Stripe: webhook endpoint (Zach, test mode)

In the **Autoshed** Stripe account, switch to **test mode** (or the test sandbox). Then go to
**Developers > Webhooks > Add destination**:

- Events from: **Your account**.
- Events, exactly these four (the ones the webhook handles, `CHECKOUT_EVENTS` in `app/lib/stripe-events.ts`):
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.async_payment_failed`
  - `checkout.session.expired`
- Destination type: **Webhook endpoint**.
- Endpoint URL: `https://template.autoshed.app/api/stripe/webhook`.

When it's created, open the destination and reveal its **Signing secret** (`whsec_...`). That value goes into
`STRIPE_WEBHOOK_SECRET` in step 6, nowhere else.

Every endpoint on the account receives every Checkout event, local `stripe listen` sessions included. The app
ignores sessions whose `metadata.appUrl` isn't its own `APP_URL`, so one test account can serve all apps and
environments.

## 5. Resend: sending domain and key (Zach)

A deployed environment **can't run without Resend**. `parseConfig` refuses to start when `APP_ENV` is `preview`
or `production` and `RESEND_API_KEY` is empty, and the Worker then answers 500 on every page, `/healthz`
included. A placeholder key would get past that check, but sign-up would still fail: email verification is
required, so nobody could confirm an account.

1. In Resend, go to **Domains > Add domain**, enter `autoshed.app` and pick a region. Resend lists the DNS records
   to add: a DKIM `TXT` at `resend._domainkey`, and an `MX` and an SPF `TXT` at `send` (the bounce subdomain).
   Some setups also add a DMARC `TXT` at `_dmarc`.
2. Add them in the Cloudflare dashboard (lab account > `autoshed.app` > **DNS > Records**), or let Resend's
   **Auto configure** (Cloudflare Domain Connect) add them. `TXT` and `MX` records are DNS-only (no proxy). They
   don't clash with the wildcard `*` AAAA record.
3. Back in Resend, click **Verify DNS records** and wait until the domain shows **Verified**.
4. **API Keys > Create API key**: permission **Sending access**, domain `autoshed.app`. Resend shows the key
   (`re_...`) once. It goes into `RESEND_API_KEY` in step 6, nowhere else.

The preview sends as `App Template <noreply@autoshed.app>` (`EMAIL_FROM` in `wrangler.jsonc`).

If verification is slow: until the domain is verified, Resend only sends from `onboarding@resend.dev`, and only to
the Resend account owner's own address. You can still deploy and run the smoke test. Sign-up emails will fail
until the domain is verified.

## 6. Set the preview secrets (Zach)

Wrangler asks for each value and doesn't echo it. If the Worker doesn't exist yet, Wrangler offers to create it:
answer yes. The Worker is called `app-template-preview`.

`BETTER_AUTH_SECRET` is a fresh random value, generated and piped in without being shown:

```powershell
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))" | npx.cmd wrangler secret put BETTER_AUTH_SECRET --config wrangler.jsonc --env preview
```

Stripe **test** secret key (`sk_test_...`, from **Developers > API keys** in test mode). Live keys are refused:

```powershell
npx.cmd wrangler secret put STRIPE_SECRET_KEY --config wrangler.jsonc --env preview
```

The webhook signing secret from step 4 (`whsec_...`):

```powershell
npx.cmd wrangler secret put STRIPE_WEBHOOK_SECRET --config wrangler.jsonc --env preview
```

The Resend sending key from step 5 (`re_...`):

```powershell
npx.cmd wrangler secret put RESEND_API_KEY --config wrangler.jsonc --env preview
```

Check that all four are set (this prints names only, read-only):

```powershell
npx.cmd wrangler secret list --config wrangler.jsonc --env preview
```

## 7. Deploy (Zach)

```powershell
npm.cmd run deploy:preview
```

This builds with `CLOUDFLARE_ENV=preview`, then runs `wrangler deploy`. The first deploy also creates the Custom
Domain `template.autoshed.app` (DNS record and certificate), which can take a minute or two. The output ends with
the version id and `template.autoshed.app (custom domain)`.

## 8. Smoke test (anyone)

```powershell
npm.cmd run smoke -- https://template.autoshed.app
```

Read-only. It checks `/healthz` (configuration valid, D1 answering, version id), the home page and its security
headers, that `/dashboard` turns anonymous visitors away, and that `GET /api/stripe/webhook` is refused. If
`/healthz` answers 500, read the logs (step 9): `config.invalid` names the missing or wrong setting.

Then check it by hand in a browser:

1. Sign up with a real address and open the emailed link.
2. Buy the example product with test card `4242 4242 4242 4242`, any future date and any CVC.
3. The dashboard shows the purchase as paid. In Stripe, the destination shows the event as delivered with a 200.

## 9. Live logs (anyone signed in)

```powershell
npx.cmd wrangler tail app-template-preview --format pretty
```

This streams requests and the app's JSON log lines (`config.invalid`, `stripe.webhook.processed`, `email.sent`,
and so on) until you press Ctrl+C. Logs never contain secrets, cookies or query strings. The same logs are under
**Workers & Pages > app-template-preview > Observability** in the dashboard.

## 10. Roll back (Zach)

List the recent deployments and versions (read-only):

```powershell
npx.cmd wrangler deployments list --name app-template-preview
```

Go back to the previous version, or name one from the list:

```powershell
npx.cmd wrangler rollback --name app-template-preview --message "Why you rolled back"
```

```powershell
npx.cmd wrangler rollback <version-id> --name app-template-preview --message "Why you rolled back"
```

A rollback swaps the Worker's code and configuration only. Two things stay as they are:

- **D1 migrations stay applied.** Keep migrations additive (new tables and nullable columns), so an older version
  still runs against the newer schema.
- **Secrets stay as they are.** If a deploy went wrong because of a secret, put the right value again with step 6.

After a rollback, run the smoke test (step 8) again.
