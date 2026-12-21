/**
 * The disclosed price click: plan cards with "Choose plan", a dialog that says nothing is for sale yet and nothing
 * was charged, and the waitlist after it. Runs on the invite server, which has PRICE_CLICK_PLANS set and checkout
 * off (e2e/harness/env.ts). Each test sends its own client address, so the clicks here are this visitor's alone.
 */
import { randomUUID } from "node:crypto";

import { expect, test, TURNSTILE_PASSED } from "../../fixtures.ts";

test("price click: “Choose plan” says nothing is for sale, counts once, and leads to the waitlist", async ({
  page,
  accounts,
}) => {
  const email = `chose-plan-${randomUUID().slice(0, 12)}@e2e.test`;
  const plans = page.getByRole("region", { name: "Plans" });
  const solo = plans.getByRole("listitem").filter({ hasText: "Solo" });
  const dialog = page.getByRole("dialog");

  await test.step("the home page shows each plan with its monthly price and a “Choose plan” button", async () => {
    await page.goto("/");
    await expect(solo).toContainText("$19 a month");
    await expect(plans.getByRole("listitem").filter({ hasText: "Crew" })).toContainText("$49.50 a month");
    await expect(plans.getByRole("button", { name: "Choose plan" })).toHaveCount(2);
  });

  await test.step("choosing Solo opens a dialog that says nothing is for sale yet and nothing was charged", async () => {
    const counted = page.waitForResponse((response) => new URL(response.url()).pathname.startsWith("/price-click"));
    await solo.getByRole("button", { name: "Choose plan" }).click();
    expect((await counted).status(), "the click is answered").toBe(200);
    await expect(dialog.getByRole("heading", { name: "Solo isn't available yet" })).toBeVisible();
    await expect(dialog).toContainText("nothing is for sale yet");
    await expect(dialog).toContainText("nothing was charged");
  });

  await test.step("closing it and choosing Solo again shows the same dialog", async () => {
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await expect(dialog).toHaveCount(0);
    const counted = page.waitForResponse((response) => new URL(response.url()).pathname.startsWith("/price-click"));
    await solo.getByRole("button", { name: "Choose plan" }).click();
    await counted;
    await expect(dialog).toContainText("nothing is for sale yet");
  });

  await test.step("“Join the waitlist” in the dialog takes the visitor to the form, which adds them", async () => {
    await dialog.getByRole("button", { name: "Join the waitlist" }).click();
    await expect(dialog).toHaveCount(0);
    const form = page.getByRole("region", { name: "Join the waitlist" });
    await expect(form.getByLabel("Email"), "the email field has focus").toBeFocused();
    await form.getByLabel("Email").fill(email);
    await expect(form.getByText(TURNSTILE_PASSED), "the spam check finishes").toBeVisible();
    await form.getByRole("button", { name: "Join the waitlist" }).click();
    await expect(form.getByText("You're on the list")).toBeVisible();
  });

  await test.step("the owner's admin page counts Solo once for today, not twice", async () => {
    await accounts.signInAsAdmin(page);
    await page.goto("/admin");
    const today = new Date().toISOString().slice(0, 10);
    const row = page
      .getByRole("region", { name: "Price clicks" })
      .getByRole("row")
      .filter({ hasText: today })
      .filter({ hasText: "Solo" });
    await expect(row, "one row for Solo today").toHaveCount(1);
    await expect(row.getByRole("cell").last(), "two clicks by one visitor count once").toHaveText("1");
  });
});
