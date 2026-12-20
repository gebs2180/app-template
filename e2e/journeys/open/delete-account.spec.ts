/**
 * T7. Delete the account: asks for the password; the user and their rows are gone; their payment record is kept
 * without `user_id`. That last fact shows in no page, so it is read from the local database (e2e/harness/db.ts).
 */
import { expect, test } from "../../fixtures.ts";
import { queryDb } from "../../harness/db.ts";

test("delete account: needs the password, removes the user and their notes, keeps the payment unnamed", async ({
  page,
  accounts,
  app,
}) => {
  const account = await accounts.createSignedIn({ name: "Test Leaver" });
  const note = `Delete me ${account.email}`;
  let purchaseId = "";

  await test.step("setup: a note and a paid purchase", async () => {
    await page.goto("/dashboard");
    await page.getByLabel("New note").fill(note);
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(page.getByRole("list", { name: "Your notes" }).getByText(note)).toBeVisible();
    await page.getByRole("button", { name: "Buy with Stripe (test mode)" }).click();
    await page.getByRole("link", { name: "Pay" }).click();
    await expect(
      page.getByRole("heading", { name: "Thanks, payment received" }),
      "setup: the purchase is paid",
    ).toBeVisible();
    purchaseId = new URL(page.url()).searchParams.get("session_id") ?? "";
    expect(purchaseId, "the success page's address carries the purchase id").toMatch(/^cs_test_/);
  });

  await test.step("a wrong password is refused and the account stays", async () => {
    await page.goto("/account");
    await page.getByLabel("Your password").fill("not the right password at all");
    await page.getByRole("button", { name: "Delete my account" }).click();
    await expect(
      page.getByText("That password isn't right."),
      "a wrong password is named as the problem",
    ).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Your account", exact: true }), "still signed in").toBeVisible();
  });

  await test.step("the right password deletes the account and says so", async () => {
    await page.getByLabel("Your password").fill(account.password);
    await page.getByRole("button", { name: "Delete my account" }).click();
    await expect(page, "deleting ends on the sign-in page").toHaveURL(/\/sign-in\?notice=account-deleted$/);
    await expect(page.getByText("Your account and everything in it are deleted.")).toBeVisible();
  });

  await test.step("the deleted account can't sign in", async () => {
    await page.getByLabel("Email").fill(account.email);
    await page.getByLabel("Password").fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("That email and password don't match an account.")).toBeVisible();
  });

  await test.step("in the database: no user, no note, and the paid purchase without a user", () => {
    const users = queryDb(app, `select id from user where email = '${account.email}'`);
    expect(users, "no user row for the address").toEqual([]);
    const notes = queryDb(app, `select id from note where body = '${note}'`);
    expect(notes, "the user's notes are deleted").toEqual([]);
    const purchases = queryDb(app, `select user_id, status, amount_total from purchase where id = '${purchaseId}'`);
    expect(purchases, "the payment record is kept, paid, with no user").toEqual([
      { user_id: null, status: "paid", amount_total: 500 },
    ]);
  });
});
