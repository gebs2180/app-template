/**
 * Who may confirm an address by opening the emailed link.
 *
 * Better Auth confirms the address and signs in whoever opens the link, and the account keeps the password typed at
 * sign-up. That is only right when both were the same person, and anyone can type anyone's address into the sign-up
 * form. So sign-up leaves a signed cookie naming the account, and the link works in one step only in that browser.
 * Anywhere else the person who reads the mail chooses a password first, which replaces the one typed at sign-up.
 *
 * No Cloudflare-only imports: auth-config.server.ts loads this, and so does the Better Auth CLI.
 */
import type { createAuthMiddleware } from "better-auth/api";
import { generateRandomString, verifyJWT } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";

import type { Database } from "../db/client.server";
import { user as userTable } from "../db/schema";
import { DEFAULT_REDIRECT, safeRedirectPath } from "./redirects";

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** Longer than the link lives, so a link asked for again the same day still works in one step. */
const COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;
/** As long as Better Auth's own reset links (resetPasswordTokenExpiresIn). */
const RESET_TOKEN_MS = 60 * 60 * 1000;

function signUpCookie(ctx: HookContext) {
  return ctx.context.createAuthCookie("sign_up", { maxAge: COOKIE_MAX_AGE_SECONDS });
}

/**
 * After /sign-up/email. Better Auth answers a sign-up it didn't carry out (the address has an account) with a made-up
 * user, so this sets a cookie either way and doesn't tell the two apart.
 */
export async function rememberSignUp(ctx: HookContext): Promise<void> {
  const returned: unknown = ctx.context.returned;
  if (typeof returned !== "object" || returned === null || !("user" in returned)) return;
  const created = returned.user;
  if (typeof created !== "object" || created === null || !("id" in created) || typeof created.id !== "string") return;
  const cookie = signUpCookie(ctx);
  await ctx.setSignedCookie(cookie.name, created.id, ctx.context.secret, cookie.attributes);
}

/**
 * Before /verify-email. For a valid link to an unconfirmed account, opened in a browser that didn't sign up for it,
 * returns the page where its reader chooses a password. Confirms nothing itself, so a mail scanner that opens links
 * changes nothing. Returns null when Better Auth should handle the link as usual.
 */
export async function choosePasswordPath(ctx: HookContext): Promise<string | null> {
  const query = (ctx.query ?? {}) as Record<string, unknown>;
  if (typeof query.token !== "string") return null;
  const payload = await verifyJWT<{ email?: unknown; updateTo?: unknown }>(query.token, ctx.context.secret);
  if (!payload || typeof payload.email !== "string" || payload.updateTo) return null;

  const found = await ctx.context.internalAdapter.findUserByEmail(payload.email);
  if (!found || found.user.emailVerified) return null;
  if ((await ctx.getSignedCookie(signUpCookie(ctx).name, ctx.context.secret)) === found.user.id) return null;

  // The same record /request-password-reset makes, so /reset-password takes it from here.
  const token = generateRandomString(24);
  await ctx.context.internalAdapter.createVerificationValue({
    value: found.user.id,
    identifier: `reset-password:${token}`,
    expiresAt: new Date(Date.now() + RESET_TOKEN_MS),
  });
  const params = new URLSearchParams({ token, confirm: "1" });
  const redirectTo = redirectToOf(query.callbackURL);
  if (redirectTo !== DEFAULT_REDIRECT) params.set("redirectTo", redirectTo);
  return `/reset-password?${params.toString()}`;
}

/** The page verifyEmailCallbackURL() was given, read back from the link's callbackURL. */
function redirectToOf(callbackURL: unknown): string {
  if (typeof callbackURL !== "string") return DEFAULT_REDIRECT;
  const query = callbackURL.split("?")[1] ?? "";
  return safeRedirectPath(new URLSearchParams(query).get("redirectTo"));
}

/**
 * After a password reset: the link came by email, so the address is confirmed too. Returns whether it wasn't before.
 */
export async function confirmAfterReset(db: Database, userId: string): Promise<boolean> {
  const confirmed = await db
    .update(userTable)
    .set({ emailVerified: true, updatedAt: new Date() })
    .where(and(eq(userTable.id, userId), eq(userTable.emailVerified, false)))
    .returning({ id: userTable.id });
  return confirmed.length > 0;
}
