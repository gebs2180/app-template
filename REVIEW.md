# Review guide

How `/code-review` judges a change in `gebs2180/app-template` (public). Every lab app copies this repo and this guide,
so a pattern let through here ships in every app. Decided by Zach, 2026-12-17.

## Always Important

- One account sees or changes another's data: a D1 query or write on per-user rows (`note`, `purchase`) without
  `eq(table.userId, user.id)`, or an id from the request used without that filter.
- Auth or session bypass: a protected loader or action without `requireUser` / `requireAdmin`, a route missing from
  `test/workers/auth-guards.test.ts`, a redirect not through `safeRedirectPath`, `auth.api.*` for user sign-in.
- Stripe state wrong: the webhook skips its signature check or `stripe_event`, a paid purchase is downgraded, access
  not gated on `hasPaidPurchase`, no `metadata.appUrl`, or a live-key path that skips `STRIPE_ALLOW_LIVE_KEYS`.
- Email to the wrong person or without consent: mail not through `getMailer`, a recipient taken from the request
  rather than the account, waitlist addresses mailed what they didn't ask for, an address in logs, alerts or Sentry.
- A migration that loses data (drop, rename, `NOT NULL` without a default) or a `-- migration-guard` reason that
  doesn't hold. A secret or real key lands in the repo, test keys included.

## How to report

- Every claim needs a file and line (no line, no finding). Flag the pattern: list every place it occurs.
- Skip `package-lock.json`, generated files (`migrations/meta/`, `app/db/auth-schema.ts`, `worker-configuration.d.ts`)
  and what CI already checks (typecheck, lint, Prettier, tests, build, migration guard, banned terms).
- Style, naming and wording are Nits. Report five at most; drop the rest.

<!-- owner-paths live check: not for merge -->
