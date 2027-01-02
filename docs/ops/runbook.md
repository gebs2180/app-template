# Operations runbook: App Template

What to do when **https://template.autoshed.app** breaks, when someone asks for their data, and how to practise a
restore. Written 2026-12-15 from the lab's live-app ops review (`docs/reviews/2026-12-14-live-app-ops.md` in
`gebs2180/autonomy`). `npm run new-app` rewrites the names and the host in this file.

Every command runs in Windows PowerShell in this app's folder (`~\projects\app-template`), on an up-to-date `main`
(`git switch main; git pull`) with `npm.cmd ci` done and Wrangler signed in to the lab account
([deploy.md](../deploy.md), steps 0 and 1). Steps marked **Zach** change something live; the rest only read.
Some sections set a PowerShell variable in one block and use it in the next: run those in the same window.

| What                     | Name                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------- |
| Host                     | `https://template.autoshed.app`                                                        |
| Worker                   | `app-template-preview`                                                                 |
| Database                 | `app-template-preview` (binding `DB`, environment `preview`)                           |
| Logs                     | **Workers & Pages > app-template-preview > Observability**, or `wrangler tail` (below) |
| Mail for users' requests | `privacy@autoshed.app` (to Zach)                                                       |

## When something looks wrong

The lab's health check (`autonomy`, workflow **live-health**, every 30 minutes) emails Zach when a check fails. Its
run page has a table of every check. Sentry, the alerts, the maintenance banner and the other switches are in
[monitoring.md](monitoring.md). Then, in this order:

1. **Is it down?** Run the smoke test. It names the failing check:

   ```powershell
   npm.cmd run smoke -- https://template.autoshed.app
   ```

2. **What is it saying?** `/healthz` names a bad setting or a missing migration:

   ```powershell
   curl.exe -s https://template.autoshed.app/healthz
   ```

3. **Did it start at a deploy?** The newest deployment's time against when the trouble started:

   ```powershell
   npx.cmd wrangler deployments list --name app-template-preview --config wrangler.jsonc
   ```

4. **Live logs** until Ctrl+C. Each user-facing error carries the `X-Request-Id` a user can screenshot:

   ```powershell
   npx.cmd wrangler tail app-template-preview --format pretty --config wrangler.jsonc
   ```

5. **Is it Cloudflare?** https://www.cloudflarestatus.com/ (Workers and D1).

Then find the incident below. When users are affected, send saved reply 1 the same evening, and reply 2 once it's
fixed.

## The five incidents

### 1. App down

- **You notice:** the health check fails, a user writes, or the smoke test fails.
- **First look:** steps 1–5 above.
- **Likely causes and fixes:**
  - **500 on every page, `config.invalid` in the logs:** a secret is missing or wrong. The log line names it. Put
    it again (Zach) with [deploy.md](../deploy.md), step 6. A Worker that can't start can't log much else.
  - **503 with `checks.migrations` listing files:** the code is newer than the database. Note the bookmark (see
    [Restore](#restore-after-a-bad-change)), then apply them (Zach):

    ```powershell
    npm.cmd run db:migrate:preview
    ```

  - **It started at a deploy:** roll back (Zach), then run the smoke test again:

    ```powershell
    npx.cmd wrangler rollback --name app-template-preview --message "Down after a deploy" --config wrangler.jsonc
    ```

    A rollback swaps code and config only: migrations and secrets stay ([deploy.md](../deploy.md), step 10).

  - **Error 1027 on every app at once:** the lab account's free daily request limit (100,000). Every app is down
    until midnight UTC; nothing to fix in the code. Send saved reply 1. Moving to Workers Paid is Zach's call.
  - **`exceededCpu` in the logs:** a request went over the free plan's 10 ms of CPU. Note which path; a session can
    look at it.
  - **Cloudflare's status page shows an incident:** wait it out; send saved reply 1 if users are affected.
- **Who to tell:** affected users (saved replies 1 and 2); the lab's main session, so it lands in the notes.

### 2. Data wrong

- **You notice:** a user says a record is missing, doubled or changed, or the admin page shows something odd.
- **First look:** the user's request ID and time; what changed near then (a deploy, a migration):

  ```powershell
  npx.cmd wrangler deployments list --name app-template-preview --config wrangler.jsonc
  ```

- **Before touching anything**, note the current bookmark, so you can always get back to now:

  ```powershell
  npx.cmd wrangler d1 time-travel info app-template-preview --config wrangler.jsonc
  ```

- **Likely causes:** a bug, a bad migration, or the user's own edit.
- **Fix:**
  - If it's still getting worse, stop new writes first: roll back to the version before the change (incident 1).
  - If a few rows are wrong, fix them by hand with `wrangler d1 execute`, with the user's OK. A session writes the
    SQL and its read-only `SELECT` check first.
  - Only if the whole database is wrong, restore it ([Restore](#restore-after-a-bad-change)). That rolls back
    **everyone's** changes since then, not just the broken ones.
- **Who to tell:** the user (saved replies 1 and 2), and say plainly what was lost, if anything.

### 3. Email not arriving

- **You notice:** a user says the sign-up or password email never came.
- **First look:** Resend (shared by every project on the account) > **Emails**: search the address, read the status
  (delivered, bounced, complained, or not there at all). Then the Worker's side, while the user tries again:

  ```powershell
  npx.cmd wrangler tail app-template-preview --format pretty --search email --config wrangler.jsonc
  ```

  `email.sent` means Resend took it; `auth.email.failed` means it didn't go out, and the line gives the reason: one of
  the codes below, from the shared mail Worker (`autoshed-mail`). `auth.email.limited` means the address has had its 3
  emails of that kind this hour, or 6 in a day. Emails that failed don't count.

- **Likely causes:**
  - **`auth.email.limited`:** the mail Worker took the earlier emails, so look those up in Resend; the newest link works for
    1 hour. They can ask again an hour after the first one, or, past the day's 6, the next day. For `verification` there
    are two other ways, each with its own count: signing in sends a new link, and **Forgot your password?** confirms the
    address too.
  - **`app_limit` or `total_limit`:** this app has sent its 50 for the UTC day, or all lab apps together their 90.
    Nothing is queued or retried: the email is lost. Both start again at 00:00 UTC.
  - **`key_refused`:** Resend no longer accepts the mail Worker's key, so no lab app can send. Zach sets a new one
    (`gebs2180/autonomy`, `workers/autoshed-mail/README.md`).
  - **`rejected`:** Resend answered with an error; the HTTP status is Resend's. A 429 is the account's own quota (on
    the free plan, 100 a day and 3,000 a month, shared with projects outside the lab).
  - **`bad_app` or `bad_sender`:** the `MAIL` binding's `props.app` or `EMAIL_FROM` in `wrangler.jsonc` is wrong.
  - **`no_answer`, `unavailable` or `unreachable`:** Resend, or the mail Worker, didn't answer. With `no_answer` the
    email may still arrive.
  - **Bounced:** a typo in the address, or a full mailbox.
  - **Delivered, but not seen:** the spam folder.
  - **Resend paused the account** (bounces over 4% or complaints over 0.08%): Resend's dashboard says so. Every app
    and project on the account stops sending.
  - **The domain's mail records changed:** Resend > **Domains > autoshed.app** no longer shows Verified.
- **Fix:** ask the user to check spam; have them request the email again once the cause is gone.
- **Who to tell:** the user. If it's a limit, a refused key or a paused account, the main session too: other apps
  are hit as well.

### 4. Stripe webhook failing

- **You notice:** a user paid but has no access, or Stripe emails about failing deliveries.
- **First look:** Stripe (Autoshed account, test mode) > **Developers > Webhooks >** this app's destination
  (`https://template.autoshed.app/api/stripe/webhook`) **> Event deliveries**: the failing events and the status the
  app answered. Then the Worker's side:

  ```powershell
  npx.cmd wrangler tail app-template-preview --format pretty --search stripe --config wrangler.jsonc
  ```

- **Likely causes:**
  - `stripe.webhook.signature_invalid` (answers 400): the signing secret in the Worker isn't this destination's.
    Put the destination's secret again (Zach), [deploy.md](../deploy.md) step 6, `STRIPE_WEBHOOK_SECRET`.
  - 5xx answers: the app is down (incident 1) or `stripe.webhook.failed` names a bug.
- **Fix:** once it answers 200 again, open each failed event in the destination and **Resend** it. The handler is
  idempotent: a resent event that was already handled changes nothing. Stripe retries by itself for up to three
  days in live mode.
- **Who to tell:** each user who paid without getting access (saved reply 2 once they have it).

### 5. Abuse or spam sign-ups

- **You notice:** the admin page's waitlist fills with junk, or Resend's volume jumps.
- **First look:** `/admin` (counts by source); Cloudflare > **Turnstile >** this app's widget (how many solves were
  rejected); Resend > **Emails** (volume, bounces, complaints); the logs for `waitlist.rate_limited`,
  `turnstile.rejected` and `waitlist.honeypot`.
- **Likely cause:** a script posting the public form.
- **Fix (Zach):** switch the form off at once in the dashboard: **Workers & Pages > app-template-preview > Settings >
  Variables and Secrets**, set `WAITLIST_ENABLED` to `false` (or `ACCESS_MODE` to `closed` for sign-up), and **Deploy**. The
  next `npm.cmd run deploy:preview` puts back what `wrangler.jsonc` says, so ask a session for a PR that sets the
  same value there, or that tightens the limits instead. Delete the junk rows from `/admin`. Then check Resend's
  bounce and complaint rates: spam sign-ups that triggered mail hurt them for every project.
- **Who to tell:** the main session.

## Restore after a bad change

D1 Time Travel can put the whole database back to any minute in the last 7 days (30 on Workers Paid). A restore
**overwrites the database in place**, loses every change made after that minute, and cancels running queries. It can
be undone: the restore prints the bookmark of the state it replaced. Time Travel doesn't survive deleting the
database.

1. Save the current state's bookmark and an export first, outside the repository (the file holds users' email
   addresses and password hashes; the export blocks the database for a moment while it runs):

   ```powershell
   npx.cmd wrangler d1 time-travel info app-template-preview --config wrangler.jsonc
   ```

   ```powershell
   New-Item -ItemType Directory -Force "$HOME\db-exports" | Out-Null; npx.cmd wrangler d1 export app-template-preview --remote --config wrangler.jsonc --env preview --output "$HOME\db-exports\app-template-preview-$(Get-Date -Format yyyyMMdd-HHmm).sql"
   ```

2. Pick the minute to go back to, in UTC, and restore (**Zach**). Wrangler names the database and asks before it
   overwrites anything: answer `y` only if the name is `app-template-preview`. Write down the "previous bookmark" it
   prints: restoring to that undoes this restore.

   ```powershell
   $when = Read-Host "Restore to (UTC, like 2026-12-18T21:00:00Z)"; npx.cmd wrangler d1 time-travel restore app-template-preview --timestamp $when --config wrangler.jsonc
   ```

3. Run the smoke test, then check the data the user reported.

## Restore drill

Done once, on the template's database only, before any app holds a stranger's records: the first real restore
shouldn't be the first restore. It needs about 30 minutes. **In an app made from the template, skip this section**:
the drill is run in the golden template's own repository (whose preview holds no real data), and an app uses
[Restore](#restore-after-a-bad-change) for real.

In one PowerShell window, in `~\projects\app-template`, on an up-to-date `main` with `npm.cmd ci` done. The
throwaway row is a note on the dashboard: the `note` table exists in every version of the template, so the drill
doesn't depend on which version the preview runs.

1. Check you're on the lab account:

   ```powershell
   npx.cmd wrangler whoami
   ```

2. Sign in at https://template.autoshed.app/sign-in?redirectTo=%2Fdashboard with the account you made when testing
   the preview. If you don't have its password, set one first (it asks for your address and a password of at least
   15 characters; this is a write, done before the bookmark so the restore keeps it):

   ```powershell
   npm.cmd run admin:create -- --env preview
   ```

3. Start the clock, read the current bookmark into `$bookmark`, and save a copy in case the window closes. It should
   print one bookmark, like `0000001a-00000000-00005143-5490f56f1ce242a4996a106dbe77bc3b`; if it prints nothing,
   stop:

   ```powershell
   $drillStart = Get-Date; $bookmark = (npx.cmd wrangler d1 time-travel info app-template-preview --json --config wrangler.jsonc | Out-String | ConvertFrom-Json).bookmark; Set-Content -Path "$HOME\restore-drill-bookmark.txt" -Value $bookmark; $bookmark
   ```

4. Add the throwaway row through the live page: on the dashboard, add a note that says `restore drill`.
5. Confirm the row is there (read-only). It should list one row:

   ```powershell
   npx.cmd wrangler d1 execute app-template-preview --remote --config wrangler.jsonc --env preview --command "SELECT body, created_at FROM note WHERE body = 'restore drill'"
   ```

6. Restore to the bookmark (**Zach**). Answer `y` only if Wrangler names `app-template-preview`. It prints a
   "previous bookmark": restoring to that would bring the note back.

   ```powershell
   npx.cmd wrangler d1 time-travel restore app-template-preview --bookmark $bookmark --config wrangler.jsonc
   ```

7. Confirm the row is gone (it should list no rows), reload the dashboard (the note is gone there too), then run the
   smoke test (every check should pass):

   ```powershell
   npx.cmd wrangler d1 execute app-template-preview --remote --config wrangler.jsonc --env preview --command "SELECT body, created_at FROM note WHERE body = 'restore drill'"
   ```

   ```powershell
   npm.cmd run smoke -- https://template.autoshed.app
   ```

8. Stop the clock and tidy up:

   ```powershell
   "Restore drill on app-template-preview: $(Get-Date -Format 'yyyy-MM-dd HH:mm'), $([math]::Round(((Get-Date) - $drillStart).TotalMinutes)) minutes"; Remove-Item "$HOME\restore-drill-bookmark.txt"
   ```

9. Send that line to the lab's main session: a session adds it under "Gate 0" in `docs/plan.md` in `autonomy`. If a
   step didn't go as written here, say which, so this section gets fixed.

## Requests for a person's data

A user writes to `privacy@autoshed.app` asking for a copy of their data, or for it to be deleted. Until export and
delete are buttons in the app, Zach does each by hand with the commands below.

1. **Answer the same day** that it's received (saved reply 3 or 4 comes later). How fast it's done is Zach's promise
   to set (ops review, decision 5); until he does, aim for within a week.
2. **Check it's them:** only act on a request from the address the account or waitlist row uses. If it comes from
   another address, reply to the account's address and ask them to confirm from there.
3. **Log it** in the private folder (`~\projects\autoshed-private`), not in this repository: the date received, the
   app, export or delete, the date done, and for a delete the bookmark from before it. No email address in the log.

The SQL below matches this repository's tables. If the app adds a table that holds personal data, add it here in the
same PR. (The template's own preview ran a version older than the `waitlist` table on 2026-12-15; against it, these
commands fail with "no such table: waitlist" until it is deployed again. It holds no one's records.)

Set the address once, in one PowerShell window (it's lowercased, and quotes are escaped for SQL):

```powershell
$email = (Read-Host "The requester's email address").Trim().ToLower(); $q = $email.Replace("'", "''"); $email
```

### Export

What the app holds about a person: their account (name, email, when), their sign-in sessions (with the IP address
and browser they signed in from), their notes, their purchases (no card data: Stripe holds that), and their
waitlist row. Password hashes are left out. This writes one JSON file outside the repository:

```powershell
New-Item -ItemType Directory -Force "$HOME\data-requests" | Out-Null; $out = "$HOME\data-requests\app-template-export-$(Get-Date -Format yyyyMMdd-HHmm).json"; npx.cmd wrangler d1 execute app-template-preview --remote --config wrangler.jsonc --env preview --json --command "SELECT id, name, email, email_verified, created_at, updated_at FROM user WHERE email = '$q'; SELECT s.created_at, s.updated_at, s.expires_at, s.ip_address, s.user_agent FROM session s JOIN user u ON u.id = s.user_id WHERE u.email = '$q'; SELECT n.body, n.created_at, n.updated_at FROM note n JOIN user u ON u.id = n.user_id WHERE u.email = '$q'; SELECT p.product_id, p.amount_total, p.currency, p.status, p.created_at FROM purchase p JOIN user u ON u.id = p.user_id WHERE u.email = '$q'; SELECT email, name, answer, utm_source, created_at FROM waitlist WHERE email = '$q'" | Out-File -Encoding utf8 $out; $out
```

Times are milliseconds since 1970 (UTC). Read the file once, attach it to saved reply 3, then delete it:

```powershell
Remove-Item $out
```

### Delete

1. Note the bookmark, so a mistake can be undone (it goes in the log):

   ```powershell
   npx.cmd wrangler d1 time-travel info app-template-preview --config wrangler.jsonc
   ```

2. See what will go (read-only). Each count should be what you expect; if all are 0, the address isn't in the app:

   ```powershell
   npx.cmd wrangler d1 execute app-template-preview --remote --config wrangler.jsonc --env preview --command "SELECT (SELECT count(*) FROM user WHERE email = '$q') AS accounts, (SELECT count(*) FROM note WHERE user_id IN (SELECT id FROM user WHERE email = '$q')) AS notes, (SELECT count(*) FROM purchase WHERE user_id IN (SELECT id FROM user WHERE email = '$q')) AS purchases, (SELECT count(*) FROM waitlist WHERE email = '$q') AS waitlist_rows"
   ```

3. Delete (**Zach**). Purchases stay, with the link to the person removed: they hold no name or email, and Stripe
   keeps the payment record it needs for tax and refunds.

   ```powershell
   npx.cmd wrangler d1 execute app-template-preview --remote --config wrangler.jsonc --env preview --command "DELETE FROM verification WHERE identifier = '$q' OR value IN (SELECT id FROM user WHERE email = '$q'); DELETE FROM session WHERE user_id IN (SELECT id FROM user WHERE email = '$q'); DELETE FROM account WHERE user_id IN (SELECT id FROM user WHERE email = '$q'); DELETE FROM note WHERE user_id IN (SELECT id FROM user WHERE email = '$q'); UPDATE purchase SET user_id = NULL WHERE user_id IN (SELECT id FROM user WHERE email = '$q'); DELETE FROM user WHERE email = '$q'; DELETE FROM waitlist WHERE email = '$q'"
   ```

4. Run step 2 again: every count should be 0.
5. Outside the database: if they paid, Stripe > **Customers**, find them, and delete the customer unless a payment
   is still refundable or disputed. Resend's log of mail sent to them expires on Resend's own schedule.
6. Send saved reply 4. It says what is still kept: Time Travel copies for up to 7 days, and any export file until
   it's deleted.

## Saved replies

Drafts for Zach to edit before first use. Sent by Zach, from his own mail, never by a session. Replace the words in
square brackets while writing; there are no commands here.

**1. We're looking at it**

> Thanks for telling me. I can see the problem and I'm working on it now. I'll write again as soon as it's fixed,
> and by [tomorrow evening] either way. Nothing you've saved is lost.

(Drop the last sentence unless you've checked it's true.)

**2. It's fixed**

> It's fixed: [one line on what was wrong, in plain words]. [If anything was lost: what, and what you did about
> it.] Sorry for the trouble, and thanks again for saying something. If you see it again, just reply here.

**3. Here's your export**

> Here's everything [app name] holds about you, attached as a file: your account, sign-ins, [notes/records] and
> purchases. It doesn't include card details, which only Stripe, our payment processor, holds. If you'd like any of
> it deleted, just reply.

**4. Your data is deleted**

> Done: your account and everything in it are deleted from [app name]. Backups that still hold a copy expire within
> 7 days, and payment records stay with Stripe, our payment processor. You don't need to do anything else.

**5. We're shutting this down**

> [App name] is closing on [date, at least 30 days away]. Until then everything works as it does now. Before that
> date you can [export your data from the app / reply and I'll send you a copy]. After it, everything is deleted.
> Thank you for trying it.

## After an incident

Two lines to the main session: what happened, when it started and ended, and what would have caught it sooner. If a
step here was wrong or missing, a session fixes this file.
