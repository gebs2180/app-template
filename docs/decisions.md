# Decisions

Each with who made it and when. New decisions go here; one that sets a rule also gets a line in
[AGENTS.md](../AGENTS.md), which wins if the two differ.

- Stack: React Router on Workers, React + shadcn/ui + Tailwind, D1 through Drizzle, Better Auth, R2/Queues/Cron,
  Stripe test mode; apps outgrowing D1 move to Postgres through Hyperdrive. Rejected: Next.js via OpenNext,
  Vercel, a Spring Boot service per app. (Zach, 2026-12-04)
- The trademark rule is in [AGENTS.md](../AGENTS.md), "Rules". (Zach, 2026-12-04)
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
- One address gets at most 3 account emails of a kind an hour and 6 a day, as in Bowerkeep. The count reuses
  `form_rate_limit`, so there is no migration; answers never change, so the pages say "look for our newest link" rather
  than "sent". The confirmation link a sign-in sends has its own count, so someone with their password can still get one.
  A failed email isn't counted: after an outage people need a link at once. (Zach asked for the limit; numbers and
  design: Session, 2026-12-28; ported to the template: Session, 2027-01-01)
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

## Background on two rules

The full text behind the short versions in [AGENTS.md](../AGENTS.md), "Rules".

- **Deny rules**: `.claude/settings.json` stops Claude Code from reading `.env*` and `.dev.vars*` (not the `.example`
  files) and from running commands that deploy, roll back, change secrets, write to or export remote D1, write to R2
  or KV (local too) or Queues, migrate or create accounts on preview or production, change the Stripe account, or
  discard work, force-push or change GitHub settings; each rule is written for Bash and for PowerShell. They match
  command text only: `sh -c`, scripts, `npx --yes wrangler`, `npm exec`, `git -C`, full binary paths, `Get-Content`
  and other tools get past them, so the rules in `AGENTS.md` still apply. Rules load when a session starts. Changing the file
  is Zach's edit (sessions are denied it). `/code-review` follows `REVIEW.md`. (Zach, 2026-12-17)
- **Owner-only files**: a pull request that touches a file on `.github/owner-paths.json` fails the `owner-paths` check
  until Zach has read it and added the label `owner-approved`. The list: `.claude/**`, `.github/**`, `REVIEW.md`,
  every `AGENTS.md` and `CLAUDE.md` (in any folder, in any letter case), `scripts/check-*.ts`,
  `scripts/lib/is-main.ts`, `scripts/banned-terms.json`, the two tests that hold the workflows and this gate,
  `stryker.config.json`; since 2026-12-29 also `wrangler.jsonc`, `vite.config.ts`, `react-router.config.ts`, `.env*`,
  `scripts/own-hosts.json`, `app/lib/auth-config.server.ts`, `app/lib/admin.server.ts`, `app/lib/invites.server.ts`
  and `app/db/owned.server.ts`; deleting or renaming a journey under `e2e/journeys/` or a migration; and any migration
  that drops, renames, deletes or rewrites rows, adds a trigger or adds a `NOT NULL` column without a default, with or
  without a `-- migration-guard:` line. Adding the label is Zach's and nobody else's: a session never adds, removes or
  recreates it, and when its PR needs it, it says so in its report and waits. The mark covers the commits it was given
  to: a new commit removes it. The check runs from `main`'s copy (`.github/workflows/owner-paths.yml`,
  `scripts/check-owner-paths.ts`), so a pull request can't change how it is judged. Keep such changes in a PR of their
  own where you can, so ordinary work doesn't wait. [docs/deploy.md](deploy.md), "Owner-only files". (Zach,
  2026-12-20)
- **Agent hold**: a pull request from a branch that starts with `claude/agent-` fails the `agent-hold` check until
  somebody has read it and added the label `agent-pr-read`. The check runs from `main`'s copy, next to `owner-paths`.
  It stops accidents, not a run that sets out to get round it: an agent run acts on GitHub as Zach.
  [docs/deploy.md](deploy.md), "Agent hold". (Autonomy main session, 2026-12-29)
