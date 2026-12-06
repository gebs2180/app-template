# Deploying and tearing down the preview

A runbook for the first deploy of this app's `preview` environment to **https://template.autoshed.app**, and for
removing it again, from Windows PowerShell in the repository root. `npm run new-app` rewrites the names and the
host in this file (see "Start a new app" in [CLAUDE.md](../CLAUDE.md)).

Steps marked **Zach** change Cloudflare, Stripe or Resend. Only Zach runs them, in his own shell. Secrets never go
into a chat, a file in the repository or a commit: each one is typed or piped straight into `wrangler secret put`.
The other steps only read.

Every `wrangler` command below passes `--config wrangler.jsonc`. After a build, Wrangler otherwise picks up the
built config in `build/server/` (through `.wrangler/deploy/config.json`) instead of the source file.

What is already in place (Zach, 2026-12-04): the lab Cloudflare account with `autoshed.app` (proxied wildcard `*`
AAAA `100::`, DNSSEC, Full (strict) TLS), a deploy API token for that account, and the Autoshed Stripe account.

## 0. Prerequisites

- Node 24 and `npm.cmd ci` done; `main` checked out and up to date (`git switch main; git pull`).
- Your shell is in this app's folder. Every command below acts on the app whose `wrangler.jsonc` is there.
- `wrangler.jsonc` `env.preview` already serves `template.autoshed.app` as a Workers Custom Domain. On deploy,
  Cloudflare creates an explicit DNS record and a certificate for that host. The explicit record is more
  specific than the wildcard `*` record, so it takes over this one host and the wildcard keeps serving the rest.
  The only conflict Cloudflare documents is an existing **CNAME** for the same host. If one exists, delete it first.

## 1. Sign in to the lab account (Zach)

Check first (read-only). If this already shows the lab account, go to step 2:

```powershell
npx.cmd wrangler whoami
```

Otherwise use one of these:

```powershell
npx.cmd wrangler login
```

Or put the deploy API token in this shell only (it isn't saved anywhere). Paste it at the prompt:

```powershell
$env:CLOUDFLARE_API_TOKEN = [System.Net.NetworkCredential]::new("", (Read-Host -AsSecureString "Cloudflare API token")).Password
```

Then run `whoami` again. It must show the **lab** account (not Rawmark's or Combpatible's), with the same
**Account ID** as `account_id` in `wrangler.jsonc`.

`wrangler login` can create Custom Domains. If you deploy with the API token and step 7 fails with an
authentication error on the domain, the token is missing a permission for Custom Domains. Run
`npx.cmd wrangler login` and deploy again.

## 2. Create the preview database (Zach)

```powershell
npx.cmd wrangler d1 create app-template-preview --config wrangler.jsonc
```

If Wrangler offers to add the database to the config, answer **No**. The printed `database_id` (a UUID, not a
secret) replaces `REPLACE_WITH_PREVIEW_DATABASE_ID` in `env.preview.d1_databases`. A build session can read it
itself with `npx.cmd wrangler d1 list --config wrangler.jsonc` and commits it through a small PR. Wait for that PR
to merge, then `git switch main; git pull` before step 3.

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
- Events, exactly these six (the ones the webhook handles, `WEBHOOK_EVENTS` in `app/lib/stripe-events.ts`):
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.async_payment_failed`
  - `checkout.session.expired`
  - `charge.refunded` (a full refund revokes the purchase)
  - `charge.dispute.closed` (a lost dispute revokes the purchase)
- Destination type: **Webhook endpoint**.
- Endpoint URL: `https://template.autoshed.app/api/stripe/webhook`.

When it's created, open the destination and reveal its **Signing secret** (`whsec_...`). That value goes into
`STRIPE_WEBHOOK_SECRET` in step 6, nowhere else. For a deployed environment the webhook secret always comes from
this dashboard endpoint, never from `stripe listen` (its secret only works for local forwarding).

An app that doesn't take payments yet can skip this step: see "Without Stripe or Resend" in step 6.

Every endpoint on the account receives every Checkout event, local `stripe listen` sessions included. The app
ignores sessions whose `metadata.appUrl` isn't its own `APP_URL`, so one test account can serve all apps and
environments. Refunds and disputes find their purchase through its PaymentIntent, so other apps' refunds change
nothing here either.

An endpoint created before the refund events were added needs them added: open the destination, **Edit
destination**, and tick `charge.refunded` and `charge.dispute.closed`.

### Managed Payments (Zach, test mode)

Checkout sets `managed_payments[enabled]` on every session: on unless a product in `app/lib/products.ts` sets
`managedPayments: false`. Turn Managed Payments on for the account in test mode (in the dashboard's settings;
see https://docs.stripe.com/payments/managed-payments/set-up) before testing checkout: sessions that ask for it
are expected to fail while it's off, though this hasn't been tried yet, so the first test checkout confirms it. Before the first live sale, confirm the account's
eligibility and its refund settings (eligible refund requests are approved automatically by default; each one
reaches the app as `charge.refunded` and revokes access).

## 5. Resend: sending domain and key (Zach)

A deployed environment **can't run without Resend**. `parseConfig` refuses to start when `APP_ENV` is `preview`
or `production` and `RESEND_API_KEY` is empty, and the Worker then answers 500 on every page, `/healthz`
included. A placeholder key would get past that check, but sign-up would still fail: email verification is
required, so nobody could confirm an account.

`autoshed.app` is shared by every lab app and was verified once (Zach, 2026-12-04). While Resend shows it as
**Verified**, go straight to item 4: each app gets its own sending key.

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

### Without Stripe or Resend

The Worker refuses to start unless all four secrets are set and look right. For a throwaway copy, or an app that
doesn't take payments or send email yet, these stand-ins pass the check without any real key. Checkout then fails,
and so does sign-up if the Resend key is a stand-in. Skip the commands for the services you did set up.

```powershell
node -e "process.stdout.write(['sk', 'test', 'NotARealKey'].join('_'))" | npx.cmd wrangler secret put STRIPE_SECRET_KEY --config wrangler.jsonc --env preview
```

The webhook stand-in is random, so nobody can sign a fake event:

```powershell
node -e "process.stdout.write('whsec_' + require('node:crypto').randomBytes(24).toString('hex'))" | npx.cmd wrangler secret put STRIPE_WEBHOOK_SECRET --config wrangler.jsonc --env preview
```

```powershell
node -e "process.stdout.write(['re', 'NotARealKey'].join('_'))" | npx.cmd wrangler secret put RESEND_API_KEY --config wrangler.jsonc --env preview
```

## 7. Deploy (Zach)

```powershell
npm.cmd run deploy:preview
```

This first runs `scripts/check-deploy.ts`, which refuses to deploy unless the checkout is `main`, has no
uncommitted changes and matches `origin/main` (it fetches first). If it refuses, do what it says (usually
`git switch main; git pull`) and run the deploy again. (A deploy from a checkout that hadn't pulled once left the
preview on old code after a merge, Zach, 2026-12-05.) For an emergency deploy of another commit, set
`$env:DEPLOY_ANY_COMMIT = "1"` for that one command, or use a rollback (step 10).

It then builds with `CLOUDFLARE_ENV=preview` and runs `wrangler deploy`. The first deploy also creates the Custom
Domain `template.autoshed.app` (DNS record and certificate), which can take a minute or two. The output ends with
the version id and `template.autoshed.app (custom domain)`.

Every later deploy: pull `main`, run step 3 if `migrations/` changed, then this step and the smoke test.

## 8. Smoke test (anyone)

```powershell
npm.cmd run smoke -- https://template.autoshed.app
```

Read-only. It checks `/healthz` (configuration valid, D1 answering, every migration in the build applied), the
home page and its security headers, that `/dashboard` turns anonymous visitors away, and that
`GET /api/stripe/webhook` is refused. It prints the version id and the git commit the Worker was built from: check
that the commit is `git rev-parse --short origin/main`.

- `/healthz` answers 500: read the logs (step 9). `config.invalid` names the missing or wrong setting.
- `/healthz` answers 503 with `checks.migrations` listing files: the database is missing those migrations. Run
  step 3, then the smoke test again.

Then, if Stripe and Resend have real keys, check it by hand in a browser:

1. Sign up with a real address and open the emailed link.
2. Buy the example product with test card `4242 4242 4242 4242`, any future date and any CVC.
3. The dashboard shows the purchase as paid. In Stripe, the destination shows the event as delivered with a 200.

## 9. Live logs (anyone signed in)

```powershell
npx.cmd wrangler tail app-template-preview --format pretty --config wrangler.jsonc
```

This streams requests and the app's JSON log lines (`config.invalid`, `stripe.webhook.processed`, `email.sent`,
and so on) until you press Ctrl+C. Logs never contain secrets, cookies or query strings. The same logs are under
**Workers & Pages > app-template-preview > Observability** in the dashboard.

## 10. Roll back (Zach)

List the recent deployments and versions (read-only):

```powershell
npx.cmd wrangler deployments list --name app-template-preview --config wrangler.jsonc
```

Go back to the previous version, or name one from the list:

```powershell
npx.cmd wrangler rollback --name app-template-preview --message "Why you rolled back" --config wrangler.jsonc
```

```powershell
npx.cmd wrangler rollback <version-id> --name app-template-preview --message "Why you rolled back" --config wrangler.jsonc
```

A rollback swaps the Worker's code and configuration only. Two things stay as they are:

- **D1 migrations stay applied.** Keep migrations additive (new tables and nullable columns), so an older version
  still runs against the newer schema.
- **Secrets stay as they are.** If a deploy went wrong because of a secret, put the right value again with step 6.

After a rollback, run the smoke test (step 8) again.

## 11. Tear down

For a dead app or a throwaway copy. **Never run this in the golden template's own repository**: its preview stays
up. Deleting is **permanent**: check that every prompt names `app-template-preview` before you confirm. A production
environment is removed the same way, with `--env production` and the `-production` names.

1. **Keep the data, if anyone needs it (Zach).** The export holds users' email addresses and password hashes, so it
   goes outside the repository:

   ```powershell
   npx.cmd wrangler d1 export app-template-preview --remote --config wrangler.jsonc --env preview --output "$HOME\app-template-preview.sql"
   ```

2. **Delete the Worker (Zach).** Its secrets and its Custom Domain `template.autoshed.app` go with it:

   ```powershell
   npx.cmd wrangler delete --config wrangler.jsonc --env preview
   ```

3. **Delete the database (Zach)**, after the Worker that uses it:

   ```powershell
   npx.cmd wrangler d1 delete app-template-preview --config wrangler.jsonc --env preview
   ```

   If the app turned on R2 or Queues in `wrangler.jsonc`, delete its buckets and queues too.

4. **Outside Cloudflare's Workers and D1 (Zach).** In the Cloudflare dashboard, check that
   `autoshed.app > DNS > Records` has no record left for `template.autoshed.app`. Leave the wildcard `*` record and
   the domain's mail records. In Stripe, delete this app's webhook destination (step 4). In Resend, delete its API
   key (step 5); the `autoshed.app` domain stays. Archive the GitHub repository if the app is gone for good.

5. **Check (anyone, read-only).** The host falls back to the wildcard record, which has no server behind it, so this
   prints `522`:

   ```powershell
   curl.exe -s -o NUL -w "%{http_code}" https://template.autoshed.app/healthz
   ```

   This fails with "This Worker does not exist on your account" (code 10007):

   ```powershell
   npx.cmd wrangler deployments list --name app-template-preview --config wrangler.jsonc
   ```

   And this no longer lists `app-template-preview`:

   ```powershell
   npx.cmd wrangler d1 list --config wrangler.jsonc
   ```
