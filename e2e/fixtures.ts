/**
 * What every journey starts from. Import `test` and `expect` from here, never from @playwright/test.
 *
 * - Each test gets its own accounts (`accounts.create()`), made through the app's real sign-up and the confirmation
 *   email, so tests never share data and run in parallel.
 * - Each test gets its own client address, so the app's rate limits count it alone.
 * - Email is read from the local capture (`mail`); the browser can't reach the network (`noNetwork`, automatic): the
 *   Turnstile script and Stripe's Checkout page are answered locally.
 *
 * AGENTS.md, "End-to-end tests", says how to add a journey.
 */
import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { test as base, expect, type APIRequestContext, type Page } from "@playwright/test";
import { parse } from "csv-parse/sync";

import { ADMIN, APPS, type AppName, FAKES_ORIGIN, SEED_INVITE_CODE, TURNSTILE } from "./harness/env.ts";

export { expect };

export interface Account {
  name: string;
  email: string;
  password: string;
}

export interface CapturedEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

interface Mail {
  /** The message to `to` whose subject matches, once it arrives (the app sends after it answers). */
  waitFor(to: string, subject: RegExp): Promise<CapturedEmail>;
  /** Every message captured for `to` so far. */
  inbox(to: string): Promise<CapturedEmail[]>;
  /** The link a message asks the reader to open. */
  linkIn(message: CapturedEmail): string;
}

interface Accounts {
  /** A new account with a confirmed address (random unless given; it must be unique). The browser stays signed out. */
  create(options?: { name?: string; email?: string }): Promise<Account>;
  /** A new account with a confirmed address, and the browser signed in as it. */
  createSignedIn(options?: { name?: string; email?: string }): Promise<Account>;
  /** Signs the browser in as the owner (ADMIN_EMAILS), through the sign-in form. */
  signInAsAdmin(page: Page): Promise<void>;
}

interface Fixtures {
  app: AppName;
  clientIp: string;
  noNetwork: undefined;
  mail: Mail;
  accounts: Accounts;
}

/**
 * The Turnstile script, answered locally: the widget "passes" at once with Cloudflare's test token, and says so,
 * as the real widget shows a tick. Wait for TURNSTILE_PASSED before submitting, as a person would.
 */
export const TURNSTILE_PASSED = "Spam check passed (test)";

const TURNSTILE_SCRIPT = `window.turnstile = {
  render(element) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = "cf-turnstile-response";
    input.value = ${JSON.stringify(TURNSTILE.token)};
    element.appendChild(input);
    element.appendChild(document.createTextNode(${JSON.stringify(TURNSTILE_PASSED)}));
    return "e2e-widget";
  },
  reset() {},
  remove() {},
};`;

/**
 * Runs in every page before its own scripts. The server sends finished HTML, and a click that lands before React
 * has attached to it does nothing. A person rarely beats it; a test always can. So until React is attached, the
 * page takes no clicks (Playwright waits and retries), and no test needs to know about it. Pages without React
 * (the fake Checkout page) mark themselves with <meta name="e2e-static">.
 */
function holdClicksUntilInteractive(): void {
  if (window.top !== window) return;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("html:not([data-e2e-interactive]) body { pointer-events: none !important; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const check = () => {
    const main = document.querySelector("main");
    const attached = main !== null && Object.keys(main).some((key) => key.startsWith("__reactProps$"));
    const isStatic = document.querySelector('meta[name="e2e-static"]') !== null;
    if (attached || isStatic) document.documentElement.setAttribute("data-e2e-interactive", "");
    else requestAnimationFrame(check);
  };
  check();
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export const test = base.extend<Fixtures>({
  /** Which app server this test's project runs against, from its base URL. */
  app: async ({ baseURL }, use) => {
    const port = Number(new URL(baseURL ?? "").port);
    const found = (Object.keys(APPS) as AppName[]).find((name) => APPS[name].port === port);
    if (!found) throw new Error(`No app server listens on ${baseURL}`);
    await use(found);
  },

  // A made-up address per test. The app reads CF-Connecting-IP (Cloudflare sets it in production), so each test has
  // its own rate-limit counters and a run can sign up and sign in as often as it needs.
  // eslint-disable-next-line no-empty-pattern -- Playwright reads a fixture's needs from this pattern
  clientIp: async ({}, use) => {
    await use(`10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}`);
  },

  extraHTTPHeaders: async ({ clientIp }, use) => {
    await use({ "CF-Connecting-IP": clientIp });
  },

  // After `goto`, wait until React is attached. Clicks are held until then anyway (holdClicksUntilInteractive), but
  // `fill` and `selectOption` don't click, and a field React controls drops what was typed before it attached.
  page: async ({ page }, use) => {
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
      const response = await goto(url, options);
      await expect(
        page.locator("html[data-e2e-interactive]"),
        `${url} never became interactive: React didn't attach to its <main> (e2e/fixtures.ts)`,
      ).toBeAttached();
      return response;
    };
    await use(page);
  },

  noNetwork: [
    async ({ context }, use) => {
      const refused: string[] = [];
      await context.addInitScript(holdClicksUntilInteractive);
      // Stripe's hosted Checkout. The app answers "Buy" with a redirect to checkout.stripe.com; Playwright can't
      // answer a redirect's target, so the redirect itself is answered with the fake Checkout page.
      await context.route("**/*", async (route) => {
        const request = route.request();
        if (request.method() !== "POST" || !request.isNavigationRequest()) return route.fallback();
        const response = await route.fetch({ maxRedirects: 0 });
        const location = response.headers().location ?? "";
        const session = /^https:\/\/checkout\.stripe\.com\/c\/pay\/(cs_test_[A-Za-z0-9]+)$/.exec(location)?.[1];
        if (response.status() !== 303 || !session) return route.fulfill({ response });
        const page = await context.request.get(`${FAKES_ORIGIN}/__e2e/checkout/${session}`);
        return route.fulfill({ status: page.status(), contentType: "text/html", body: await page.text() });
      });
      // Everything else outside this computer: the Turnstile script is answered here, the rest is refused.
      await context.route(
        (url) => !LOCAL_HOSTS.has(url.hostname),
        async (route) => {
          const url = new URL(route.request().url());
          if (url.hostname === "challenges.cloudflare.com" && url.pathname === "/turnstile/v0/api.js") {
            return route.fulfill({ contentType: "text/javascript", body: TURNSTILE_SCRIPT });
          }
          refused.push(route.request().url());
          return route.abort("internetdisconnected");
        },
      );
      await use(undefined);
      expect(refused, "the browser tried to reach the network; a run must need none").toEqual([]);
    },
    { auto: true },
  ],

  mail: async ({ playwright }, use) => {
    const api = await playwright.request.newContext();
    const inbox = async (to: string) => {
      const response = await api.get(`${FAKES_ORIGIN}/__e2e/emails`, { params: { to } });
      return (await response.json()) as CapturedEmail[];
    };
    await use({
      inbox,
      async waitFor(to, subject) {
        let found: CapturedEmail | undefined;
        await expect
          .poll(
            async () => {
              found = (await inbox(to)).find((message) => subject.test(message.subject));
              return found?.subject ?? null;
            },
            { message: `an email to ${to} with a subject matching ${String(subject)}` },
          )
          .not.toBeNull();
        return found as CapturedEmail;
      },
      linkIn(message) {
        const link = /https?:\/\/\S+/.exec(message.text)?.[0];
        if (!link) throw new Error(`The email "${message.subject}" has no link`);
        return link;
      },
    });
    await api.dispose();
  },

  accounts: async ({ playwright, context, baseURL, clientIp, app, mail }, use) => {
    const origin = baseURL ?? "";
    const opened: APIRequestContext[] = [];

    /** Signs up through the app's own API and opens the emailed link; `api` ends up holding the session. */
    async function signUp(
      name: string,
      email = `user-${randomUUID().slice(0, 12)}@e2e.test`,
    ): Promise<{ account: Account; api: APIRequestContext }> {
      const api = await playwright.request.newContext({
        baseURL: origin,
        extraHTTPHeaders: { Origin: origin, "CF-Connecting-IP": clientIp },
      });
      opened.push(api);
      const account: Account = {
        name,
        email,
        password: `e2e-password-${randomUUID()}`,
      };
      const response = await api.post("/api/auth/sign-up/email", {
        data: {
          name: account.name,
          email: account.email,
          password: account.password,
          callbackURL: "/verify-email",
          ...(app === "invite" ? { inviteCode: SEED_INVITE_CODE } : {}),
        },
      });
      expect(response.status(), `seeding: sign-up for ${account.email}`).toBe(200);
      const confirmation = await mail.waitFor(account.email, /^Confirm your email/);
      const confirmed = await api.get(mail.linkIn(confirmation));
      expect(new URL(confirmed.url()).pathname, "seeding: the confirmation link signs the account in").toBe(
        "/dashboard",
      );
      return { account, api };
    }

    await use({
      async create({ name = "Test Person", email } = {}) {
        return (await signUp(name, email)).account;
      },
      async createSignedIn({ name = "Test Person", email } = {}) {
        const { account, api } = await signUp(name, email);
        await context.addCookies((await api.storageState()).cookies);
        return account;
      },
      async signInAsAdmin(page) {
        await signIn(page, ADMIN);
      },
    });
    for (const api of opened) await api.dispose();
  },
});

/** Signs in through the sign-in form and waits for the dashboard. */
export async function signIn(page: Page, account: Pick<Account, "email" | "password">): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page, "signing in lands on the dashboard").toHaveURL(/\/dashboard$/);
}

/** Clicks a download link and returns the file's name and text. */
export async function download(page: Page, linkName: string | RegExp): Promise<{ filename: string; text: string }> {
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: linkName }).click()]);
  return { filename: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
}

/** A CSV file's rows, each a list of cells. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = parse(text, { bom: true, relax_column_count: true, skip_empty_lines: false });
  return rows;
}

/**
 * One section of the account export (app/lib/account.server.ts): a line with the table's name, a header row, then
 * its rows up to the next blank line. Returns the rows keyed by column name.
 */
export function exportSection(text: string, name: string): Record<string, string>[] {
  const rows = csvRows(text);
  const start = rows.findIndex((row) => row.length === 1 && row[0] === name);
  if (start === -1) throw new Error(`The export has no "${name}" section`);
  const header = rows[start + 1] ?? [];
  const body: Record<string, string>[] = [];
  for (const row of rows.slice(start + 2)) {
    if (row.length === 0 || (row.length === 1 && row[0] === "")) break;
    body.push(Object.fromEntries(header.map((column, index) => [column, row[index] ?? ""])));
  }
  return body;
}
