# Accounts and sign-in

How accounts work.
The rules that always apply are in [AGENTS.md](../AGENTS.md). If this file contradicts it, AGENTS.md wins: report it.

## Auth

- Config: `app/lib/auth-config.server.ts`. Email verification is required before sign-in; passwords are 15 to 128
  characters (`MIN_PASSWORD_LENGTH`, following NIST SP 800-63B rev. 4 for a password that is the only factor);
  sign-in, sign-up and email endpoints are rate limited (counters in D1).
- One address gets at most 3 emails an hour and 6 a day of each kind: confirmation, confirmation sent by a sign-in with
  the right password, password reset, welcome (`takeEmailTurn` in `app/lib/rate-limit.server.ts`, called by
  `sendInBackground` in the auth config). The response doesn't wait for the check, so the page answers the same whether
  the email went out, was held back, or has no account. Links already sent keep working for their hour. An email that
  fails to send isn't counted, and one whose count can't be written is sent anyway. A new kind of account email goes
  through `sendInBackground` too. Counters are in `form_rate_limit` under a keyed hash of the address, and are deleted
  with its other counters once they are a day old (`deleteOldAttempts`).
- Auth forms call Better Auth from the browser (`app/lib/auth-client.ts`) so its origin checks and rate limits
  apply. Server-side `auth.api.*` calls skip both: don't use them for user-facing sign-in or sign-up.
- Sign-up makes no account for an address in `ADMIN_EMAILS`, and answers as it does for an address that already has
  one. Who may sign up, and the invite check, are in [landing-page-stack.md](landing-page-stack.md).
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
