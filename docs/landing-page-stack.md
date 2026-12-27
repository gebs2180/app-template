# Landing-page stack

The waitlist, access modes, early access, `/admin` and usage counts.
The rules that always apply are in [AGENTS.md](../AGENTS.md). If this file contradicts it, AGENTS.md wins: report it.

## How it works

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
