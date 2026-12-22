import { describe, expect, it } from "vitest";

import { checkStripeKeyPolicy, ConfigError, isLiveStripeKey, loadConfig, parseConfig } from "~/lib/config.server";

// Fake keys, built from parts so secret scanners don't flag them.
const key = (...parts: string[]) => parts.join("_");
const SK_TEST = key("sk", "test", "configTestOnly0000");
const RK_TEST = key("rk", "test", "configTestOnly0000");
const SK_LIVE = key("sk", "live", "configTestOnly0000");
const RK_LIVE = key("rk", "live", "configTestOnly0000");
const WHSEC = key("whsec", "configTestOnly0000");

/** Stands in for the shared mail Worker's binding (env.MAIL). Config only checks that it is there. */
const MAIL = { send: () => Promise.resolve({ ok: true, id: "email_1" }) };

const local = {
  APP_ENV: "local",
  APP_URL: "http://localhost:5173",
  EMAIL_FROM: "App <noreply@autoshed.app>",
  STRIPE_ALLOW_LIVE_KEYS: "false",
  BETTER_AUTH_SECRET: "a".repeat(32),
  STRIPE_SECRET_KEY: "",
  STRIPE_WEBHOOK_SECRET: "",
};

const production = {
  ...local,
  APP_ENV: "production",
  APP_URL: "https://app.example.com",
  MAIL,
  STRIPE_SECRET_KEY: SK_TEST,
  STRIPE_WEBHOOK_SECRET: WHSEC,
  // The landing-page stack is on by default; test/workers/landing.test.ts covers its settings.
  ADMIN_EMAILS: "owner@example.com",
  TURNSTILE_SITE_KEY: "configTestOnlySiteKey",
  TURNSTILE_SECRET_KEY: "configTestOnlySecret",
};

function problemsFor(env: Record<string, unknown>): string[] {
  try {
    parseConfig(env);
    return [];
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
}

const mentionsLiveKey = (problems: string[]) => problems.some((problem) => problem.includes("live key"));

describe("live Stripe key guard", () => {
  it.each([
    ["sk_live_", SK_LIVE],
    ["rk_live_", RK_LIVE],
  ])("refuses a %s key locally", (_, liveKey) => {
    expect(mentionsLiveKey(problemsFor({ ...local, STRIPE_SECRET_KEY: liveKey, STRIPE_WEBHOOK_SECRET: WHSEC }))).toBe(
      true,
    );
  });

  it("refuses a live key in preview, even with the flag set", () => {
    const problems = problemsFor({
      ...production,
      APP_ENV: "preview",
      STRIPE_SECRET_KEY: SK_LIVE,
      STRIPE_ALLOW_LIVE_KEYS: "true",
    });
    expect(mentionsLiveKey(problems)).toBe(true);
    expect(problems.some((problem) => problem.includes("STRIPE_ALLOW_LIVE_KEYS may only be"))).toBe(true);
  });

  it("refuses a live key in production without the flag", () => {
    expect(mentionsLiveKey(problemsFor({ ...production, STRIPE_SECRET_KEY: SK_LIVE }))).toBe(true);
    expect(mentionsLiveKey(problemsFor({ ...production, STRIPE_SECRET_KEY: RK_LIVE }))).toBe(true);
  });

  it("accepts a live key only in production with the flag set", () => {
    const config = parseConfig({ ...production, STRIPE_SECRET_KEY: SK_LIVE, STRIPE_ALLOW_LIVE_KEYS: "true" });
    expect(config.stripe?.mode).toBe("live");
  });

  it("refuses the flag outside production, even with test keys", () => {
    const problems = problemsFor({ ...local, STRIPE_ALLOW_LIVE_KEYS: "true" });
    expect(problems.some((problem) => problem.includes("STRIPE_ALLOW_LIVE_KEYS may only be"))).toBe(true);
  });

  it("accepts secret and restricted test keys", () => {
    expect(parseConfig({ ...local, STRIPE_SECRET_KEY: SK_TEST, STRIPE_WEBHOOK_SECRET: WHSEC }).stripe?.mode).toBe(
      "test",
    );
    expect(parseConfig({ ...production, STRIPE_SECRET_KEY: RK_TEST }).stripe?.mode).toBe("test");
  });

  it("never puts a key in an error message", () => {
    const problems = problemsFor({ ...production, STRIPE_SECRET_KEY: SK_LIVE });
    expect(problems.join("\n")).not.toContain(SK_LIVE);
    expect(problems.join("\n")).not.toContain("configTestOnly");
  });

  it("checkStripeKeyPolicy and isLiveStripeKey agree", () => {
    expect(isLiveStripeKey(SK_LIVE)).toBe(true);
    expect(isLiveStripeKey(RK_LIVE)).toBe(true);
    expect(isLiveStripeKey(SK_TEST)).toBe(false);
    expect(checkStripeKeyPolicy({ appEnv: "production", secretKey: SK_LIVE, allowLiveKeys: true })).toEqual([]);
    expect(checkStripeKeyPolicy({ appEnv: "production", secretKey: SK_TEST, allowLiveKeys: false })).toEqual([]);
  });
});

describe("parseConfig", () => {
  it("runs locally with only the auth secret: checkout off, email to the console", () => {
    const config = parseConfig(local);
    expect(config.appEnv).toBe("local");
    expect(config.appUrl).toBe("http://localhost:5173");
    expect(config.stripe).toBeUndefined();
    expect(config.mail).toBeUndefined();
  });

  it("requires a long enough auth secret", () => {
    expect(problemsFor({ ...local, BETTER_AUTH_SECRET: "" })).toEqual([expect.stringContaining("BETTER_AUTH_SECRET")]);
    expect(problemsFor({ ...local, BETTER_AUTH_SECRET: "short" })).toEqual([
      expect.stringContaining("at least 32 characters"),
    ]);
  });

  it("requires both Stripe secrets once either is set", () => {
    expect(problemsFor({ ...local, STRIPE_SECRET_KEY: SK_TEST })).toEqual([
      expect.stringContaining("STRIPE_WEBHOOK_SECRET is missing"),
    ]);
    expect(problemsFor({ ...local, STRIPE_WEBHOOK_SECRET: WHSEC })).toEqual([
      expect.stringContaining("STRIPE_SECRET_KEY is missing"),
    ]);
  });

  it("rejects keys that aren't Stripe secret keys", () => {
    const publishable = key("pk", "test", "configTestOnly0000");
    expect(problemsFor({ ...local, STRIPE_SECRET_KEY: publishable, STRIPE_WEBHOOK_SECRET: WHSEC })).toHaveLength(1);
    expect(problemsFor({ ...local, STRIPE_SECRET_KEY: SK_TEST, STRIPE_WEBHOOK_SECRET: "not-a-whsec" })).toHaveLength(1);
  });

  it("requires every secret, https and no placeholders once deployed", () => {
    const problems = problemsFor({
      ...production,
      APP_ENV: "preview",
      APP_URL: "http://app-template-preview.REPLACE_ME.workers.dev",
      EMAIL_FROM: "App <noreply@REPLACE_ME.example>",
      MAIL: undefined,
      STRIPE_SECRET_KEY: "",
      STRIPE_WEBHOOK_SECRET: "",
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining("APP_URL must use https"),
        expect.stringContaining("APP_URL still contains a REPLACE_ME placeholder"),
        expect.stringContaining("EMAIL_FROM still contains a REPLACE_ME placeholder"),
        expect.stringContaining("The MAIL binding is missing"),
        expect.stringContaining("STRIPE_SECRET_KEY is missing"),
        expect.stringContaining("STRIPE_WEBHOOK_SECRET is missing"),
      ]),
    );
  });

  it("runs in preview with the mail binding and no RESEND_API_KEY", () => {
    const config = parseConfig({ ...production, APP_ENV: "preview" });
    expect(config.appEnv).toBe("preview");
    expect(config.mail).toBe(MAIL);
  });

  it.each(["preview", "production"])("refuses %s without the mail binding, and says what to add", (APP_ENV) => {
    expect(problemsFor({ ...production, APP_ENV, MAIL: undefined })).toEqual([
      expect.stringMatching(/The MAIL binding is missing.*"services".*wrangler\.jsonc/),
    ]);
    // An old key doesn't stand in for it.
    expect(problemsFor({ ...production, APP_ENV, MAIL: undefined, RESEND_API_KEY: "re_configTestOnly" })).toHaveLength(
      1,
    );
  });

  it("refuses a deployed sender the mail Worker would refuse: alerts couldn't report it, they use the same sender", () => {
    for (const EMAIL_FROM of [
      "App <noreply@other.example>",
      "App <noreply@autoshed.app.evil.example>",
      "App <noreply@hello.autoshed.app>",
      "Pets, Inc <noreply@autoshed.app>",
    ]) {
      expect(problemsFor({ ...production, EMAIL_FROM })).toEqual([expect.stringContaining("EMAIL_FROM must be")]);
    }
    expect(problemsFor({ ...production, EMAIL_FROM: "Sitslot <noreply@autoshed.app>" })).toEqual([]);
    expect(problemsFor({ ...production, EMAIL_FROM: "noreply@autoshed.app" })).toEqual([]);
  });

  it("requires APP_URL to be a bare origin, and localhost for local", () => {
    expect(problemsFor({ ...production, APP_URL: "https://app.example.com/app" })).toEqual([
      expect.stringContaining("must be an origin"),
    ]);
    expect(problemsFor({ ...local, APP_URL: "https://app.example.com" })).toEqual([
      expect.stringContaining("must point at localhost"),
    ]);
  });

  it("rejects an unknown APP_ENV", () => {
    expect(problemsFor({ ...local, APP_ENV: "staging" })).toEqual([expect.stringContaining("APP_ENV")]);
  });

  it("loadConfig parses each env object once", () => {
    const env = { ...local };
    expect(loadConfig(env)).toBe(loadConfig(env));
  });
});
