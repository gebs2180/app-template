/** T3. Sign in and sign out. */
import { expect, test } from "../../fixtures.ts";

test("sign-in: wrong password refused, right password in, sign out, and back to the page asked for", async ({
  page,
  accounts,
}) => {
  const account = await accounts.create({ name: "Test Returner" });

  await test.step("a wrong password is refused with one message for any mismatch", async () => {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(account.email);
    await page.getByLabel("Password").fill("not the right password at all");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Couldn't sign you in")).toBeVisible();
    await expect(page.getByText("That email and password don't match an account.")).toBeVisible();
  });

  await test.step("the right password opens the dashboard, with the signed-in menu", async () => {
    await page.getByLabel("Password").fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { name: "Hello, Test Returner" })).toBeVisible();
    const menu = page.getByRole("navigation", { name: "Main" });
    await expect(menu.getByRole("link", { name: "Dashboard" })).toBeVisible();
    await expect(menu.getByRole("link", { name: "Account" })).toBeVisible();
    await expect(menu.getByRole("button", { name: "Sign out" })).toBeVisible();
  });

  await test.step("“Sign out” ends on the sign-in page with “You're signed out.”", async () => {
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in\?notice=signed-out$/);
    await expect(page.getByText("You're signed out.")).toBeVisible();
  });

  await test.step("a signed-out visit to the account page asks for sign-in, then returns there", async () => {
    await page.goto("/account");
    await expect(page, "signed out, the account page sends to sign-in").toHaveURL(/\/sign-in\?redirectTo=%2Faccount$/);
    await page.getByLabel("Email").fill(account.email);
    await page.getByLabel("Password").fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page, "signing in returns to the page asked for").toHaveURL(/\/account$/);
    await expect(page.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
  });
});
