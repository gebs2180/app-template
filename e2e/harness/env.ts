/**
 * What the end-to-end run is made of: the app servers (one per sign-up mode), the local fakes that stand in for
 * Stripe, Resend and Turnstile, and the made-up values they share. Nothing here is a real key or a real account:
 * every value exists only in the throwaway local database under .e2e/.
 */
import { join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dirname, "../..");
/** Throwaway state: one local D1 per app server. Deleted and rebuilt at the start of every run. */
export const STATE_DIR = resolve(REPO_ROOT, ".e2e");

/** The local server that answers the Worker's calls to Stripe, Resend and Turnstile (e2e/harness/fakes.ts). */
export const FAKES_PORT = 5189;
export const FAKES_ORIGIN = `http://127.0.0.1:${FAKES_PORT}`;

/** One app server per ACCESS_MODE the journeys need. Not 5173, so a dev server can stay up during a run. */
export const APPS = {
  open: { port: 5181, vars: { ACCESS_MODE: "open" } },
  // Also the disclosed price click (price-click.spec.ts), which needs checkout off: an invite-only first version with
  // plan cards on its home page.
  invite: {
    port: 5182,
    vars: { ACCESS_MODE: "invite", CHECKOUT_ENABLED: "false", PRICE_CLICK_PLANS: "Solo:19,Crew:49.50" },
  },
} as const satisfies Record<string, { port: number; vars: Record<string, string> }>;
export type AppName = keyof typeof APPS;

/** Where an app server keeps its local D1. */
export function stateDir(app: AppName): string {
  return join(STATE_DIR, `state-${app}`);
}

export function appUrl(app: AppName): string {
  return `http://localhost:${APPS[app].port}`;
}

/** The owner's account, made in the local database before the server starts (ADMIN_EMAILS names it). */
export const ADMIN = { email: "owner@e2e.test", password: "e2e-owner-local-password", name: "Admin" } as const;

/**
 * An invite code written to the local database before the server starts, so tests that only need an account in
 * invite mode can make one. The invite journey itself makes its codes in /admin. 26 characters of the invite
 * alphabet (app/lib/invites.ts), which has no "o", "l", "0" or "1".
 */
export const SEED_INVITE_CODE = "e2eseedinvitee2eseedinvite";

/** Cloudflare's published always-pass Turnstile test keys, and the token its test widget returns. */
export const TURNSTILE = {
  siteKey: "1x00000000000000000000AA",
  secretKey: "1x0000000000000000000000000000000AA",
  token: "XXXX.DUMMY.TOKEN.XXXX",
} as const;

/** Stripe-looking fakes, built from parts so secret scanners stay quiet. Checked by the app's config, sent nowhere. */
export const STRIPE = {
  secretKey: ["sk", "test", "e2eOnlyNotARealKey0000"].join("_"),
  webhookSecret: ["whsec", "e2eOnlyNotARealSecret0000"].join("_"),
} as const;

/** Every var and secret an app server runs with. Passed on the command line, so no .dev.vars is needed or read. */
export function appVars(app: AppName): Record<string, string> {
  return {
    APP_ENV: "local",
    APP_URL: appUrl(app),
    BETTER_AUTH_SECRET: "e2e-only-better-auth-secret-not-used-anywhere-else",
    STRIPE_SECRET_KEY: STRIPE.secretKey,
    STRIPE_WEBHOOK_SECRET: STRIPE.webhookSecret,
    // Set, so the app sends through its real Resend code path; the outbound stub delivers it to the local fake.
    RESEND_API_KEY: "re_e2eOnlyNotARealKey",
    ADMIN_EMAILS: ADMIN.email,
    TURNSTILE_SITE_KEY: TURNSTILE.siteKey,
    TURNSTILE_SECRET_KEY: TURNSTILE.secretKey,
    WAITLIST_ENABLED: "true",
    CHECKOUT_ENABLED: "true",
    EARLY_ACCESS_BANNER: "false",
    PRICE_CLICK_PLANS: "",
    // Read only by the test-only Worker entry (e2e/harness/worker.ts): where outbound calls are answered.
    E2E_FAKE_ORIGIN: FAKES_ORIGIN,
    ...APPS[app].vars,
  };
}
