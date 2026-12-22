/** Page-view counting, and the switches: the landing-page stack, closed sign-up and checkout. */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { pageView } from "~/db/schema";
import { getAuth } from "~/lib/auth.server";
import { ConfigError, parseConfig } from "~/lib/config.server";
import * as dashboard from "~/routes/dashboard";
import * as home from "~/routes/home";
import * as signUp from "~/routes/sign-up";

import { createFetchHandler } from "../../workers/handler";
import { APP_URL, createAppContext, createSignedInUser, get, post, routeArgs, testEnv, thrownBy } from "./helpers";

const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36";
const html = () => Promise.resolve(new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }));

async function visit(path: string, headers: Record<string, string> = {}, method = "GET", env = testEnv()) {
  const ctx = createExecutionContext();
  const request = new Request(new URL(path, APP_URL), { method, headers: { "User-Agent": BROWSER, ...headers } });
  await createFetchHandler(html)(request, env, ctx);
  await waitOnExecutionContext(ctx);
}

const viewsToday = async () => {
  const rows = await createAppContext().app.db.select().from(pageView);
  return rows.sort((a, b) => a.utmSource.localeCompare(b.utmSource));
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

/** A deployed environment with everything but the landing-page stack's settings. Fake values only. */
const deployed = {
  APP_ENV: "preview",
  APP_URL: "https://app.example.com",
  EMAIL_FROM: "App <noreply@autoshed.app>",
  BETTER_AUTH_SECRET: "a".repeat(32),
  MAIL: { send: () => Promise.resolve({ ok: true, id: undefined }) },
  STRIPE_SECRET_KEY: ["sk", "test", "landingTestOnly0000"].join("_"),
  STRIPE_WEBHOOK_SECRET: ["whsec", "landingTestOnly0000"].join("_"),
};

describe("page views", () => {
  it("counts people on the home page by day and source, and nothing else", async () => {
    await visit("/?utm_source=ads");
    await visit("/?utm_source=ads&gclid=abc");
    await visit("/?utm_source=direct-note");
    await visit("/");

    await visit("/sign-in");
    await visit("/", {}, "HEAD");
    await visit("/", {}, "POST");
    await visit("/", { "User-Agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" });
    await visit("/", { "User-Agent": "smoke-test/1.0" });
    await visit("/", { "User-Agent": "" });
    await visit("/", { "Sec-Purpose": "prefetch" });
    await visit("/", { Purpose: "prerender" });
    await visit("/", { Cookie: "__Secure-better-auth.session_token=x" });
    // Off: nothing is counted.
    await visit("/?utm_source=ads", {}, "GET", testEnv({ WAITLIST_ENABLED: "false" }));

    const day = new Date().toISOString().slice(0, 10);
    expect(await viewsToday()).toEqual([
      { day, utmSource: "ads", views: 2 },
      { day, utmSource: "direct-note", views: 1 },
      { day, utmSource: "none", views: 1 },
    ]);
  });
});

describe("defaults", () => {
  it("turn every switch on, with no admin and no Turnstile locally", () => {
    const config = parseConfig({
      APP_ENV: "local",
      APP_URL,
      EMAIL_FROM: "App <noreply@autoshed.app>",
      BETTER_AUTH_SECRET: "a".repeat(32),
    });
    expect(config.features).toEqual({ waitlist: true, access: "open", checkout: true });
    expect(config.adminEmails).toEqual([]);
    expect(config.turnstile).toBeUndefined();
  });

  it("read the admin list in lowercase, ignoring blanks", () => {
    const config = parseConfig({ ...testEnv(), ADMIN_EMAILS: " Owner@Example.Test , ,second@example.test" });
    expect(config.adminEmails).toEqual(["owner@example.test", "second@example.test"]);
  });
});

describe("the landing-page stack's settings", () => {
  it("are required deployed while it is on", () => {
    const problems = problemsFor(deployed);
    expect(problems.some((problem) => problem.startsWith("ADMIN_EMAILS is required"))).toBe(true);
    expect(problems.some((problem) => problem.startsWith("TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are"))).toBe(
      true,
    );
    const config = parseConfig({
      ...deployed,
      ADMIN_EMAILS: "owner@example.test",
      TURNSTILE_SITE_KEY: "site-key",
      TURNSTILE_SECRET_KEY: "turnstile-test-secret",
    });
    expect(config.turnstile).toEqual({ siteKey: "site-key", secretKey: "turnstile-test-secret" });
    expect(config.adminEmails).toEqual(["owner@example.test"]);
  });

  it("aren't needed while it is off, and Turnstile isn't read", () => {
    const config = parseConfig({ ...deployed, WAITLIST_ENABLED: "false", TURNSTILE_SITE_KEY: "only-the-site-key" });
    expect(config.features.waitlist).toBe(false);
    expect(config.adminEmails).toEqual([]);
    expect(config.turnstile).toBeUndefined();
    // ADMIN_EMAILS still names the owner (usage counts in /admin, alerts) when it's set, so it must be addresses.
    expect(() => parseConfig({ ...deployed, WAITLIST_ENABLED: "false", ADMIN_EMAILS: "not an address" })).toThrow(
      /ADMIN_EMAILS/,
    );
  });

  it("refuse half a Turnstile setup", () => {
    expect(() => parseConfig({ ...testEnv({ TURNSTILE_SITE_KEY: "only-the-site-key" }) })).toThrow(/set together/);
    expect(() => parseConfig({ ...testEnv({ TURNSTILE_SECRET_KEY: "only-the-secret" }) })).toThrow(/set together/);
  });

  it("refuse an admin list that isn't email addresses", () => {
    expect(() => parseConfig({ ...testEnv(), ADMIN_EMAILS: "owner@example.test, owner" })).toThrow(/ADMIN_EMAILS/);
  });

  it("refuse a switch that isn't true or false", () => {
    expect(problemsFor({ ...testEnv(), WAITLIST_ENABLED: "yes" }).join()).toContain("WAITLIST_ENABLED");
  });
});

describe("with the landing-page stack off", () => {
  const off = () => testEnv({ WAITLIST_ENABLED: "false" });

  it("shows the plain home page and refuses waitlist posts", async () => {
    const { context } = createAppContext(off());
    expect(home.loader(routeArgs(get("/?utm_source=ads"), context))).toEqual({ waitlist: null, indexable: false });
    expect(
      await thrownBy(() => home.action(routeArgs(post("/", { email: "off@example.test" }), context))),
    ).toMatchObject({ init: { status: 404 } });
  });
});

describe("with sign-up and checkout switched off", () => {
  const off = () => testEnv({ ACCESS_MODE: "closed", CHECKOUT_ENABLED: "false" });

  it("refuses sign-up at the page and at the API", async () => {
    const { context, app } = createAppContext(off());
    expect(await thrownBy(() => signUp.loader(routeArgs(get("/sign-up"), context)))).toMatchObject({
      init: { status: 404 },
    });
    const response = await getAuth(app).handler(
      new Request(`${APP_URL}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_URL },
        body: JSON.stringify({ name: "X", email: "x@example.test", password: "long-enough-password" }),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("not enabled");
  });

  it("refuses checkout, even for a signed-in user", async () => {
    const user = await createSignedInUser("buyer@example.test");
    const { context } = createAppContext(off());
    const result = await dashboard.action(
      routeArgs(post("/dashboard", { intent: "checkout", productId: "example" }, user.cookie), context),
    );
    expect(result).toMatchObject({ init: { status: 404 } });
    const page = await dashboard.loader(routeArgs(get("/dashboard", user.cookie), context));
    expect(page.showCheckout).toBe(false);
  });
});
