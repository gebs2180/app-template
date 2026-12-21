/**
 * The price click's promise: while "Choose plan" is on a page, nothing on that page can take a payment. Checked in
 * three places: the app refuses PRICE_CLICK_PLANS with CHECKOUT_ENABLED "true" (test/workers/price-click.test.tsx),
 * this test reads wrangler.jsonc and the landing page's source on every CI run, and the smoke test reads the
 * deployed page (test/node/smoke.test.ts).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";

import { paymentLinksIn, priceClickConfigProblems } from "../../scripts/lib/payment-links.ts";

const repoRoot = resolve(import.meta.dirname, "../..");

/** Every file that renders or serves the landing page's plan card and dialog. */
const LANDING_FILES = [
  "app/routes/home.tsx",
  "app/routes/price-click.ts",
  "app/components/price-click.tsx",
  "app/lib/price-click.ts",
  "app/lib/price-click.server.ts",
];

describe("finding payment links", () => {
  it.each([
    ['<a href="https://buy.stripe.com/test_abc123">Pay</a>', "https://buy.stripe.com/test_abc123"],
    ['<a href="https://checkout.stripe.com/c/pay/cs_test_x">Pay</a>', "https://checkout.stripe.com/c/pay/cs_test_x"],
    ['<a href="https://billing.stripe.com/p/login/x">Billing</a>', "https://billing.stripe.com/p/login/x"],
    ['<form action="/checkout/start" method="post">', 'action="/checkout/start"'],
    ['<a href="/dashboard?checkout=1">Buy</a>', 'href="/dashboard?checkout=1"'],
    ['<button name="intent" value="checkout">Buy</button>', 'value="checkout"'],
    ['<a href="https://www.paypal.com/paypalme/x">Tip</a>', "https://www.paypal.com/paypalme/x"],
    ['<script src="https://js.stripe.com/v3/"></script>', "https://js.stripe.com/v3/"],
  ])("finds %s", (html, found) => {
    expect(paymentLinksIn(html)).toEqual([found]);
  });

  it("finds nothing in a page without one", () => {
    expect(
      paymentLinksIn('<h2>Plans</h2><p>$19 a month</p><button type="submit">Choose plan</button><a href="#waitlist">'),
    ).toEqual([]);
  });
});

describe("the price click's settings in wrangler.jsonc", () => {
  it("flag plans set beside checkout", () => {
    expect(
      priceClickConfigProblems("preview", {
        WAITLIST_ENABLED: "true",
        CHECKOUT_ENABLED: "true",
        PRICE_CLICK_PLANS: "Solo:19",
      }),
    ).toEqual(['preview: PRICE_CLICK_PLANS is set while CHECKOUT_ENABLED is "true"']);
    expect(
      priceClickConfigProblems("preview", {
        WAITLIST_ENABLED: "true",
        CHECKOUT_ENABLED: "false",
        PRICE_CLICK_PLANS: "Solo:19",
      }),
    ).toEqual([]);
    expect(
      priceClickConfigProblems("local", { WAITLIST_ENABLED: "true", CHECKOUT_ENABLED: "true", PRICE_CLICK_PLANS: "" }),
    ).toEqual([]);
  });

  it.each([undefined, "preview", "production"])("hold in the %s environment", (env) => {
    const config = unstable_readConfig({ config: resolve(repoRoot, "wrangler.jsonc"), env });
    expect(config.vars).toHaveProperty("PRICE_CLICK_PLANS");
    expect(priceClickConfigProblems(env ?? "local", config.vars)).toEqual([]);
  });
});

describe("the landing page's source", () => {
  it.each(LANDING_FILES)("%s has no payment link and doesn't reach the payment code", (file) => {
    const source = readFileSync(resolve(repoRoot, file), "utf8");
    expect(paymentLinksIn(source)).toEqual([]);
    expect(source).not.toMatch(/payments\.server|stripe\.server|from "stripe"|createCheckoutSession/);
  });
});
