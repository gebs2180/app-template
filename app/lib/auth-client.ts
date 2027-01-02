/**
 * Browser-side Better Auth client. Auth forms call it directly so requests go through Better Auth's own handler,
 * with its origin checks and rate limits. Only call it from event handlers (it needs `window`).
 */
import { createAuthClient } from "better-auth/client";

let client: ReturnType<typeof createAuthClient> | undefined;

export function getAuthClient() {
  client ??= createAuthClient({
    baseURL: window.location.origin,
    // Better Auth's default fetch plugin sends the browser to `callbackURL` after sign-in. We pass `callbackURL`
    // for the confirmation email only, and the forms decide where to go next themselves.
    disableDefaultFetchPlugins: true,
  });
  return client;
}

interface AuthError {
  code?: string | undefined;
  status?: number | undefined;
}

/** Turns a Better Auth error into a message for the person at the keyboard. Never echoes server internals. */
export function authErrorMessage(error: AuthError, fallback = "Something went wrong. Try again."): string {
  if (error.status === 429) return "Too many attempts. Wait a minute, then try again.";
  switch (error.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "That email and password don't match an account.";
    case "EMAIL_NOT_VERIFIED":
      return "Confirm your email address first. We've sent you a new link. If none comes, use the newest one you have, or choose “Forgot your password?”: a new password also confirms your address.";
    case "PASSWORD_TOO_SHORT":
      return "Your password is too short.";
    case "PASSWORD_TOO_LONG":
      return "Your password is too long.";
    case "INVALID_PASSWORD":
      return "That password isn't right.";
    case "PASSWORD_REQUIRED":
      return "Enter your password.";
    case "INVITE_INVALID":
      return "That invite code isn't valid any more. Ask the person who sent it for a new one.";
    case "INVALID_TOKEN":
      return "This link has expired or was already used. Request a new one.";
    case "INVALID_EMAIL":
      return "Enter a valid email address.";
    default:
      return fallback;
  }
}
