/**
 * T5. Checkout to the success page, with the purchase recorded.
 *
 * Stripe is local: the Worker's call to create a Checkout Session is answered by the fake (e2e/harness/fakes.ts),
 * the browser sees a fake Checkout page in place of checkout.stripe.com, and "Pay" delivers a
 * `checkout.session.completed` webhook signed with Stripe's test-signature helper. The app's payments code is
 * unchanged.
 */
import { download, expect, exportSection, test } from "../../fixtures.ts";

test("checkout: paying shows the success page and records a paid purchase", async ({ page, accounts }) => {
  await accounts.createSignedIn();

  await test.step("the dashboard offers the product at $5.00, with no purchases yet", async () => {
    await page.goto("/dashboard");
    const product = page.getByRole("region", { name: "Example product" });
    await expect(product.getByText("$5.00", { exact: true }), "the product's price").toBeVisible();
    await expect(product.getByText("None yet."), "no purchases before checkout").toBeVisible();
  });

  await test.step("“Buy with Stripe” opens Checkout for the product and its price", async () => {
    await page.getByRole("button", { name: "Buy with Stripe (test mode)" }).click();
    await expect(page.getByRole("heading", { name: "Fake Checkout (end-to-end run)" })).toBeVisible();
    await expect(page.getByText("Example product"), "Checkout names the product").toBeVisible();
    await expect(page.getByText("Total: $5.00"), "Checkout charges the product's price").toBeVisible();
  });

  await test.step("paying returns to the success page, which says $5.00 was received", async () => {
    await page.getByRole("link", { name: "Pay" }).click();
    await expect(page, "Checkout returns to the app's success page").toHaveURL(
      /\/checkout\/success\?session_id=cs_test_/,
    );
    await expect(
      page.getByRole("heading", { name: "Thanks, payment received" }),
      "the success page says the payment was received (the webhook marked it paid)",
    ).toBeVisible();
    await expect(page.getByText("We received your payment of $5.00.")).toBeVisible();
  });

  await test.step("the dashboard lists the purchase as Paid", async () => {
    await page.getByRole("link", { name: "Back to your dashboard" }).click();
    const purchases = page.getByRole("list", { name: "Your purchases" });
    await expect(purchases.getByRole("listitem"), "exactly one purchase").toHaveCount(1);
    await expect(purchases.getByRole("listitem")).toContainText("Example product · $5.00");
    await expect(purchases.getByRole("listitem")).toContainText("Paid");
  });

  await test.step("the account export has the purchase: example-product, 500, usd, paid", async () => {
    await page.goto("/account");
    const { text } = await download(page, "Download my data");
    const purchases = exportSection(text, "purchase");
    expect(purchases, "one purchase row in the export").toHaveLength(1);
    expect(purchases[0]).toMatchObject({
      product_id: "example-product",
      amount_total: "500",
      currency: "usd",
      status: "paid",
    });
  });
});

test("checkout: cancelling returns to the dashboard and charges nothing", async ({ page, accounts }) => {
  await accounts.createSignedIn();
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Buy with Stripe (test mode)" }).click();
  await page.getByRole("link", { name: "Cancel" }).click();

  await expect(page, "cancelling returns to the dashboard").toHaveURL(/\/dashboard\?checkout=cancelled$/);
  await expect(page.getByText("Checkout cancelled. You weren't charged.")).toBeVisible();
  const purchases = page.getByRole("list", { name: "Your purchases" });
  await expect(purchases.getByRole("listitem"), "the started checkout shows once").toHaveCount(1);
  await expect(purchases.getByRole("listitem"), "a cancelled checkout is never Paid").not.toContainText("Paid");
});

test("checkout: a webhook with a bad signature doesn't mark the purchase paid", async ({ page, accounts }) => {
  await accounts.createSignedIn();
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Buy with Stripe (test mode)" }).click();

  // The same "Pay" link, with the webhook signed by a secret that isn't the app's.
  const pay = await page.getByRole("link", { name: "Pay" }).getAttribute("href");
  await page.goto(`${pay}?signature=bad`);

  await expect(
    page.getByRole("heading", { name: "Payment processing" }),
    "unpaid without a valid webhook",
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to your dashboard" }).click();
  const purchases = page.getByRole("list", { name: "Your purchases" });
  await expect(purchases.getByRole("listitem")).toContainText("Processing");
  await expect(purchases.getByRole("listitem"), "a forged webhook never pays").not.toContainText("Paid");
});
