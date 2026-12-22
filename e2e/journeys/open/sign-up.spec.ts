/** T1. Sign up in open mode, with email confirmation. Also runs once at desktop width (playwright.config.ts). */
import { randomUUID } from "node:crypto";

import { expect, test } from "../../fixtures.ts";

test("sign-up: a new person signs up, confirms by email and lands on their dashboard", async ({ page, mail }) => {
  const person = {
    name: "Test Newcomer",
    email: `newcomer-${randomUUID().slice(0, 12)}@e2e.test`,
    password: "a long enough test passphrase",
  };

  await test.step("the home page leads to the sign-up form", async () => {
    await page.goto("/");
    await page.getByRole("link", { name: "Create an account", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Create an account" })).toBeVisible();
  });

  await test.step("signing up shows “Check your email” with the address", async () => {
    await page.getByLabel("Name").fill(person.name);
    await page.getByLabel("Email").fill(person.email);
    await page.getByLabel("Password").fill(person.password);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    await expect(page.getByText(person.email), "the page names the address the link went to").toBeVisible();
  });

  await test.step("signing in before confirming is refused, and a new link is sent", async () => {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(person.email);
    await page.getByLabel("Password").fill(person.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Confirm your email address first. We've sent you a new link.")).toBeVisible();
  });

  await test.step("the emailed link confirms the address and opens the dashboard, signed in", async () => {
    const confirmation = await mail.waitFor(person.email, /^Confirm your email for /);
    await page.goto(mail.linkIn(confirmation));
    await expect(page, "the confirmation link ends on the dashboard").toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { name: `Hello, ${person.name}` })).toBeVisible();
    await expect(page.getByText(`Signed in as ${person.email}`)).toBeVisible();
  });

  await test.step("a welcome email follows, to the same address", async () => {
    const welcome = await mail.waitFor(person.email, /^Welcome to /);
    expect(welcome.to, "the welcome email's recipient").toBe(person.email);
    expect(mail.linkIn(welcome), "the welcome email links to the dashboard").toMatch(/\/dashboard$/);
  });
});

test("sign-up: a password under 15 characters creates no account", async ({ page }) => {
  const email = `short-${randomUUID().slice(0, 12)}@e2e.test`;
  const password = "only14chars-ok";

  await page.goto("/sign-up");
  await page.getByLabel("Name").fill("Test Newcomer");
  await page.getByLabel("Email").fill(email);
  // Typed key by key: the browser only checks a field's minimum length after real typing.
  await page.getByLabel("Password").pressSequentially(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Create an account" }), "the form stays put").toBeVisible();
  await expect(page.getByText("At least 15 characters."), "the form says how long a password must be").toBeVisible();

  // No account exists: the same address and password can't sign in.
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("That email and password don't match an account.")).toBeVisible();
});

test("sign-up: the emailed link, opened in another browser, asks for a password first", async ({
  page,
  browser,
  mail,
}) => {
  const email = `two-browsers-${randomUUID().slice(0, 12)}@e2e.test`;
  const typedFirst = "the passphrase typed at sign-up";
  const chosen = "the passphrase chosen from the mail";

  await test.step("someone signs up", async () => {
    await page.goto("/sign-up");
    await page.getByLabel("Name").fill("Test Newcomer");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(typedFirst);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  });

  const elsewhere = await browser.newContext();
  const phone = await elsewhere.newPage();
  await test.step("the link opens a form for a password, not the account", async () => {
    await phone.goto(mail.linkIn(await mail.waitFor(email, /^Confirm your email for /)));
    await expect(phone.getByRole("heading", { name: "Choose a password to finish" })).toBeVisible();
    await phone.getByLabel("New password", { exact: true }).fill(chosen);
    await phone.getByLabel("Repeat the new password").fill(chosen);
    await phone.getByRole("button", { name: "Save new password" }).click();
    await expect(phone.getByText("Your email address is confirmed.")).toBeVisible();
  });

  const signIn = async (password: string) => {
    await phone.goto("/sign-in");
    await phone.getByLabel("Email").fill(email);
    await phone.getByLabel("Password").fill(password);
    await phone.getByRole("button", { name: "Sign in" }).click();
  };
  await test.step("only the password chosen there works", async () => {
    await signIn(typedFirst);
    await expect(phone.getByText("That email and password don't match an account.")).toBeVisible();
    await signIn(chosen);
    await expect(phone).toHaveURL(/\/dashboard$/);
  });
  await elsewhere.close();
});
