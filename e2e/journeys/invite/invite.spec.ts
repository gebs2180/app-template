/** T2. Sign up by invite: the owner makes a code in /admin; a used, made-up or revoked code is refused. */
import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../../fixtures.ts";

const REFUSED = "That invite code isn't valid any more. Ask the person who sent it for a new one.";

/** As the owner, on /admin: makes a one-account invite for `label` and returns its link. */
async function makeInvite(page: Page, label: string): Promise<string> {
  await page.getByLabel("Who it's for").fill(label);
  await page.getByRole("button", { name: "Make an invite link" }).click();
  await expect(page.getByText(`Invite link for ${label}`)).toBeVisible();
  const link = await page.getByRole("textbox", { name: "Invite link" }).inputValue();
  expect(link, "the invite link carries a 26-character code").toMatch(/\/sign-up\?invite=[a-z2-9]{26}$/);
  return link;
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("You're signed out.")).toBeVisible();
}

async function fillSignUp(page: Page, person: { name: string; email: string; password: string }): Promise<void> {
  await page.getByLabel("Name").fill(person.name);
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Password").fill(person.password);
  await page.getByRole("button", { name: "Create account" }).click();
}

const newPerson = (name: string) => ({
  name,
  email: `invitee-${randomUUID().slice(0, 12)}@e2e.test`,
  password: "a long enough test passphrase",
});

test("invite: the owner's link signs one person up, then is used up and refused", async ({ page, accounts, mail }) => {
  const label = `Invitee ${randomUUID().slice(0, 8)}`;
  const invitee = newPerson("Test Invitee");
  let link = "";

  await test.step("the owner opens Admin and makes an invite link: 0 of 1 used, active", async () => {
    await accounts.signInAsAdmin(page);
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Admin" }).click();
    await expect(page.getByRole("heading", { name: "Invites" })).toBeVisible();
    link = await makeInvite(page, label);
    const row = page.getByRole("row").filter({ hasText: label });
    await expect(row.getByText("0 of 1")).toBeVisible();
    await expect(row.getByText("active", { exact: true })).toBeVisible();
    await signOut(page);
  });

  await test.step("the invitee opens the link, with the code filled in, and signs up", async () => {
    await page.goto(link);
    await expect(page.getByText("is open by invite.")).toBeVisible();
    await expect(page.getByLabel("Invite code"), "the link fills in the code").toHaveValue(/^[a-z2-9]{26}$/);
    await fillSignUp(page, invitee);
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  });

  await test.step("the emailed link opens the invitee's dashboard", async () => {
    await page.goto(mail.linkIn(await mail.waitFor(invitee.email, /^Confirm your email for /)));
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { name: "Hello, Test Invitee" })).toBeVisible();
    await signOut(page);
  });

  await test.step("a second person with the same link is refused", async () => {
    await page.goto(link);
    await fillSignUp(page, newPerson("Test Latecomer"));
    await expect(page.getByText("Couldn't create your account"), "a used-up invite creates no account").toBeVisible();
    await expect(page.getByText(REFUSED)).toBeVisible();
  });

  await test.step("the owner's admin page shows the invite as 1 of 1, used up", async () => {
    await accounts.signInAsAdmin(page);
    await page.goto("/admin");
    const row = page.getByRole("row").filter({ hasText: label });
    await expect(row.getByText("1 of 1")).toBeVisible();
    await expect(row.getByText("used up", { exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: /^Revoke/ }), "a used-up invite can't be revoked").toHaveCount(0);
  });
});

test("invite: a made-up code is refused", async ({ page }) => {
  await page.goto("/sign-up?invite=abcdefghjkmnpqrstuvwxyz234");
  await expect(page.getByLabel("Invite code")).toHaveValue("abcdefghjkmnpqrstuvwxyz234");
  await fillSignUp(page, newPerson("Test Guesser"));
  await expect(page.getByText("Couldn't create your account")).toBeVisible();
  await expect(page.getByText(REFUSED)).toBeVisible();
});

test("invite: a revoked invite is refused", async ({ page, accounts }) => {
  const label = `Revoked ${randomUUID().slice(0, 8)}`;
  await accounts.signInAsAdmin(page);
  await page.goto("/admin");
  const link = await makeInvite(page, label);

  page.once("dialog", (dialog) => {
    expect(dialog.message(), "revoking asks first").toBe(`Revoke the invite for ${label}?`);
    void dialog.accept();
  });
  await page.getByRole("button", { name: `Revoke the invite for ${label}` }).click();
  await expect(page.getByRole("row").filter({ hasText: label }).getByText("revoked", { exact: true })).toBeVisible();
  await signOut(page);

  await page.goto(link);
  await fillSignUp(page, newPerson("Test Revoked"));
  await expect(page.getByText("Couldn't create your account")).toBeVisible();
  await expect(page.getByText(REFUSED)).toBeVisible();
});

test("invite: signed-out pages offer no “Create account” link", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /Create (an )?account/ }), "home page and header").toHaveCount(0);
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Create (an )?account/ }), "sign-in page").toHaveCount(0);
});

test("invite: a page that doesn't exist offers no account links", async ({ page }) => {
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Create (an )?account|Sign in/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Go to the home page" })).toBeVisible();
});

test("invite: the harness can seed an account in invite mode, for journeys that start signed in", async ({
  page,
  accounts,
}) => {
  const account = await accounts.createSignedIn({ name: "Test Seeded" });
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Hello, Test Seeded" })).toBeVisible();
  await expect(page.getByText(`Signed in as ${account.email}`)).toBeVisible();
});
