/**
 * T4. The waitlist form on the landing page. Turnstile runs with Cloudflare's always-pass test keys; its script and
 * its verify call are answered locally (e2e/fixtures.ts, e2e/harness/fakes.ts).
 */
import { randomUUID } from "node:crypto";

import { csvRows, download, expect, test, TURNSTILE_PASSED } from "../../fixtures.ts";

test("waitlist: joining shows “You're on the list”, and the owner sees the entry and its CSV row", async ({
  page,
  accounts,
}) => {
  const entry = {
    email: `waiting-${randomUUID().slice(0, 12)}@e2e.test`,
    name: "Test Waiter",
    answer: `A paper notebook. Entry ${randomUUID().slice(0, 8)}.`,
  };

  await test.step("the form accepts an email, a name and an answer", async () => {
    await page.goto("/");
    const form = page.getByRole("region", { name: "Join the waitlist" });
    await form.getByLabel("Email").fill(entry.email);
    await form.getByLabel("Name (optional)").fill(entry.name);
    await form.getByLabel(/^What do you use today/).fill(entry.answer);
    await expect(form.getByText(TURNSTILE_PASSED), "the spam check finishes").toBeVisible();
    await form.getByRole("button", { name: "Join the waitlist" }).click();
    await expect(form.getByText("You're on the list")).toBeVisible();
  });

  await test.step("the owner's admin page lists the address with its name and answer", async () => {
    await accounts.signInAsAdmin(page);
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Admin" }).click();
    await expect(page.getByRole("heading", { name: /^Waitlist \(\d+\)$/ })).toBeVisible();
    const row = page.getByRole("listitem").filter({ hasText: entry.email });
    await expect(row, "one waitlist row for the address").toHaveCount(1);
    await expect(row).toContainText(entry.name);
    await expect(row).toContainText(entry.answer);
  });

  await test.step("“Download CSV” has a row with the address, name and answer", async () => {
    const { filename, text } = await download(page, "Download CSV");
    expect(filename).toBe("waitlist.csv");
    const rows = csvRows(text);
    expect(rows[0], "the CSV's header").toEqual(["joined_at_utc", "email", "name", "answer", "source"]);
    const mine = rows.filter((cells) => cells[1] === entry.email);
    expect(mine, "one CSV row for the address").toHaveLength(1);
    expect(mine[0]?.slice(1)).toEqual([entry.email, entry.name, entry.answer, "none"]);
  });
});

test("waitlist: an address that isn't one is refused and nothing is added", async ({ page, accounts }) => {
  const bad = `nodomain-${randomUUID().slice(0, 12)}@nodomain`;

  await page.goto("/");
  const form = page.getByRole("region", { name: "Join the waitlist" });
  await form.getByLabel("Email").fill(bad);
  await expect(form.getByText(TURNSTILE_PASSED)).toBeVisible();
  await form.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(form.getByText("Couldn't add you yet")).toBeVisible();
  await expect(form.getByText("Enter your email address, like you@example.com.")).toBeVisible();
  await expect(form.getByLabel("Email"), "the form keeps what was typed").toHaveValue(bad);

  await accounts.signInAsAdmin(page);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: /^Waitlist \(\d+\)$/ })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: bad }), "no waitlist row for it").toHaveCount(0);
});

const TURNSTILE_URL = "https://challenges.cloudflare.com/turnstile/**";
const NOT_LOADED = /^The spam check couldn't load, so the form can't be sent yet\./;

test("waitlist: a blocked spam check says so, and the next visit to the page tries again", async ({ page }) => {
  await page.route(TURNSTILE_URL, (route) => route.abort("blockedbyclient"));
  await page.goto("/");
  const form = page.getByRole("region", { name: "Join the waitlist" });
  await expect(form.getByText(NOT_LOADED)).toBeVisible();

  await page.unroute(TURNSTILE_URL);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await page.goBack();
  await expect(form.getByText(TURNSTILE_PASSED)).toBeVisible();
  await expect(form.getByText(NOT_LOADED)).toHaveCount(0);
});

test("waitlist: a spam check that fails after the visitor left the page is tried again on the next visit", async ({
  page,
}) => {
  let fail = () => {};
  const held = new Promise<void>((resolve) => (fail = resolve));
  await page.route(TURNSTILE_URL, async (route) => {
    await held;
    await route.abort("connectionreset");
  });
  await page.goto("/", { waitUntil: "commit" });
  const script = page.locator('script[src^="https://challenges.cloudflare.com/"]');
  await expect(script).toHaveCount(1);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in/);

  fail();
  await expect(script, "the failed script tag is gone").toHaveCount(0);
  await page.unroute(TURNSTILE_URL);
  await page.goBack();
  const form = page.getByRole("region", { name: "Join the waitlist" });
  await expect(form.getByText(TURNSTILE_PASSED)).toBeVisible();
});

test("waitlist: a spam check that never answers says so after ten seconds, and recovers if it loads", async ({
  page,
}) => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(TURNSTILE_URL, async (route) => {
    await held;
    await route.fallback();
  });
  await page.clock.install();
  await page.goto("/", { waitUntil: "commit" });
  const form = page.getByRole("region", { name: "Join the waitlist" });
  await expect(page.locator("html[data-e2e-interactive]")).toHaveCount(1);
  await expect(form.getByText(NOT_LOADED)).toHaveCount(0);
  await page.clock.fastForward(11_000);
  await expect(form.getByText(NOT_LOADED)).toBeVisible();

  answer();
  await expect(form.getByText(TURNSTILE_PASSED)).toBeVisible();
  await expect(form.getByText(NOT_LOADED)).toHaveCount(0);
});
