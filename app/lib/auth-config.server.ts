/**
 * Better Auth configuration: email + password, email verification and password reset, stored in D1 through the
 * Drizzle adapter.
 *
 * This module has no Cloudflare-only imports so the Better Auth CLI can load it (see scripts/auth-schema.config.ts).
 * Request code uses `getAuth()` from ./auth.server instead.
 */
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";

import type { Database } from "../db/client.server";
import * as schema from "../db/schema";
import { deleteAccountLeftovers } from "./account.server";
import type { AppConfig } from "./config.server";
import { choosePasswordPath, confirmAfterReset, rememberSignUp } from "./email-confirmation.server";
import { passwordResetEmail, verificationEmail, welcomeEmail } from "./emails";
import type { EmailMessage, Mailer } from "./email.server";
import { claimInvite, INVITE_FIELD, isInviteUsable } from "./invites.server";
import { log, serializeError } from "./log.server";
import { returnEmailTurn, takeEmailTurn } from "./rate-limit.server";

/** NIST SP 800-63B rev. 4: at least 15 characters for a password that is the only factor. */
export const MIN_PASSWORD_LENGTH = 15;
export const MAX_PASSWORD_LENGTH = 128;

export interface AuthDeps {
  db: Database;
  config: AppConfig;
  mailer: Mailer;
  /** Keeps the Worker alive for work that finishes after the response, e.g. `waitUntil` from cloudflare:workers. */
  waitUntil: (promise: Promise<unknown>) => void;
  appName: string;
}

const INVITE_REFUSED = { code: "INVITE_INVALID", message: "This invite isn't valid any more." };

/** The invite code a sign-up request carries, if any. */
function inviteCodeOf(body: unknown): unknown {
  return typeof body === "object" && body !== null && INVITE_FIELD in body
    ? (body as Record<string, unknown>)[INVITE_FIELD]
    : undefined;
}

/** Each kind has its own count per address. "sign-in-link" is the confirmation link a sign-in with the password sends. */
type EmailKind = "verification" | "sign-in-link" | "password-reset" | "welcome";

function isSignIn(request: Request): boolean {
  return new URL(request.url).pathname.endsWith("/sign-in/email");
}

export function createAuth({ db, config, mailer, waitUntil, appName }: AuthDeps) {
  const byInvite = config.features.access === "invite";

  /**
   * Send mail without the response waiting for it. Awaiting it would let response timing reveal whether an account
   * exists, and a slow mail API would slow down sign-up. The per-address limit is checked here too, so an email that
   * is held back changes nothing the visitor sees. An email that fails to send isn't counted.
   */
  function sendInBackground(kind: EmailKind, message: EmailMessage): Promise<void> {
    const turn = { secret: config.authSecret, kind, address: message.to };
    /** A count that can't be read or written must not cost someone their link. */
    const uncounted = (error: unknown) => {
      log.error("auth.email.limit_failed", { kind, error: serializeError(error) });
      return true;
    };
    async function send() {
      if (!(await takeEmailTurn(db, turn).catch(uncounted))) {
        log.warn("auth.email.limited", { kind });
        return;
      }
      try {
        await mailer.send(message);
      } catch (error) {
        await returnEmailTurn(db, turn).catch(uncounted);
        throw error;
      }
    }
    waitUntil(
      send().catch((error: unknown) => {
        log.error("auth.email.failed", { kind, error: serializeError(error) });
      }),
    );
    return Promise.resolve();
  }

  /** Once, when the address is first confirmed. */
  function sendWelcome(to: string): Promise<void> {
    return sendInBackground("welcome", {
      to,
      ...welcomeEmail({ appName, url: `${config.appUrl}/dashboard`, canReply: Boolean(config.supportEmail) }),
    });
  }

  return betterAuth({
    appName,
    baseURL: config.appUrl,
    secret: config.authSecret,
    trustedOrigins: [config.appUrl],
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: config.features.access === "closed",
      requireEmailVerification: true,
      autoSignIn: false,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, url }) =>
        sendInBackground("password-reset", { to: user.email, ...passwordResetEmail({ appName, url }) }),
      onPasswordReset: async ({ user }) => {
        if (await confirmAfterReset(db, user.id)) await sendWelcome(user.email);
      },
    },
    user: {
      // The account page's "Delete my account" (app/routes/account.tsx). The user row's foreign keys delete or
      // unlink every user-owned row; beforeDelete removes what refers to them without one, first, so a failure
      // there stops the deletion and a retry does both.
      deleteUser: {
        enabled: true,
        beforeDelete: async (deleted) => {
          await deleteAccountLeftovers(db, deleted);
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          // An address in ADMIN_EMAILS gets its account from `npm run admin:create`, never from public sign-up. Better
          // Auth answers a FORBIDDEN here as it answers an address that already has an account, so nobody can use
          // sign-up to find out which addresses these are.
          // ACCESS_MODE "invite": every new user uses one use of a valid code, claimed atomically, or isn't created.
          before: async (newUser, ctx) => {
            if (config.adminEmails.includes(newUser.email.toLowerCase())) throw new APIError("FORBIDDEN");
            if (byInvite && !(await claimInvite(db, inviteCodeOf(ctx?.body)))) {
              throw new APIError("BAD_REQUEST", INVITE_REFUSED);
            }
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Refuse a bad invite before Better Auth looks up the email, so the answer is the same whether or not the
        // address has an account. The claim itself happens when the user is created (databaseHooks above).
        if (byInvite && ctx.path === "/sign-up/email" && !(await isInviteUsable(db, inviteCodeOf(ctx.body)))) {
          throw new APIError("BAD_REQUEST", INVITE_REFUSED);
        }
        // Better Auth deletes an account on a "fresh" session alone (signed in within a day). Ask for the password
        // every time instead: a session left open on a shared computer mustn't be enough.
        if (ctx.path === "/delete-user") {
          const body: unknown = ctx.body;
          const password = typeof body === "object" && body !== null && "password" in body ? body.password : undefined;
          if (typeof password !== "string" || password.length === 0) {
            throw new APIError("BAD_REQUEST", { code: "PASSWORD_REQUIRED", message: "Enter your password." });
          }
        }
        if (ctx.path === "/verify-email") {
          const path = await choosePasswordPath(ctx);
          if (path) throw ctx.redirect(`${config.appUrl}${path}`);
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-up/email") await rememberSignUp(ctx);
      }),
    },
    emailVerification: {
      sendOnSignUp: true,
      // An unverified user who tries to sign in gets a fresh link (the old one may have expired).
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60,
      // Better Auth skips this for an address already confirmed.
      afterEmailVerification: (user) => sendWelcome(user.email),
      sendVerificationEmail: ({ user, url }, request) =>
        sendInBackground(request && isSignIn(request) ? "sign-in-link" : "verification", {
          to: user.email,
          ...verificationEmail({ appName, url }),
        }),
    },
    rateLimit: {
      enabled: true,
      // Workers isolates don't share memory, so counters live in D1 (the rate_limit table).
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 60, max: 3 },
        "/send-verification-email": { window: 60, max: 3 },
        // Each attempt checks a password.
        "/delete-user": { window: 60, max: 5 },
      },
    },
    advanced: {
      // Workers don't set X-Forwarded-For; Cloudflare puts the client IP in CF-Connecting-IP.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      useSecureCookies: config.appUrl.startsWith("https://"),
    },
    // Better Auth's own messages, as JSON lines like the rest of the app. Keep the level at warn: some info
    // messages name email addresses (a sign-up for an address that already has an account, for example).
    logger: {
      level: "warn",
      log: (level, message, ...details: unknown[]) => {
        log[level]("better-auth", { message, ...(details.length > 0 ? { details } : {}) });
      },
    },
    telemetry: { enabled: false },
  });
}

export type Auth = ReturnType<typeof createAuth>;
