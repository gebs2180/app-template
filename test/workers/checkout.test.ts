import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { purchase } from "~/db/schema";
import { EXAMPLE_PRODUCT, PRODUCTS, type Product } from "~/lib/products";
import { action } from "~/routes/dashboard";

import { APP_URL, createAppContext, createSignedInUser, post, routeArgs, testEnv, thrownBy } from "./helpers";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Stands in for the Stripe API: records the request and answers like Checkout Session creation does. */
function stubStripe(response: () => Response) {
  const calls: { url: string; method: string; body: URLSearchParams; authorization: string | null }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.text().then((body) => {
      calls.push({
        url: request.url,
        method: request.method,
        body: new URLSearchParams(body),
        authorization: request.headers.get("Authorization"),
      });
      return response();
    });
  });
  return calls;
}

const session = {
  id: "cs_test_stubbed",
  object: "checkout.session",
  url: "https://checkout.stripe.com/c/pay/cs_test_stubbed",
  amount_total: 500,
  currency: "usd",
};

describe("checkout", () => {
  it("creates a Checkout Session for the signed-in user and records a pending purchase", async () => {
    const buyer = await createSignedInUser("checkout@example.test");
    const calls = stubStripe(() => Response.json(session));
    const { context, app } = createAppContext();

    const thrown = await thrownBy(() =>
      action(
        routeArgs(post("/dashboard", { intent: "checkout", productId: "example-product" }, buyer.cookie), context),
      ),
    );

    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).status).toBe(303);
    expect((thrown as Response).headers.get("Location")).toBe(session.url);

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(call?.method).toBe("POST");
    expect(call?.body.get("mode")).toBe("payment");
    expect(call?.body.get("client_reference_id")).toBe(buyer.id);
    expect(call?.body.get("metadata[userId]")).toBe(buyer.id);
    expect(call?.body.get("metadata[appUrl]")).toBe(APP_URL);
    expect(call?.body.get("line_items[0][price_data][unit_amount]")).toBe("500");
    expect(call?.body.get("line_items[0][price_data][product_data][tax_code]")).toBe(EXAMPLE_PRODUCT.taxCode);
    expect(call?.body.get("success_url")).toBe(
      "http://localhost:5173/checkout/success?session_id={CHECKOUT_SESSION_ID}",
    );

    const row = await app.db.select().from(purchase).where(eq(purchase.id, session.id)).get();
    expect(row).toMatchObject({ status: "pending", userId: buyer.id, productId: "example-product" });
  });

  it("gives every product a Stripe tax code", () => {
    // A product without a tax code must not compile: `npm run typecheck` fails if this line stops being an error.
    // @ts-expect-error -- taxCode is required
    const untaxed: Product = {
      id: "untaxed",
      name: "Untaxed",
      description: "No tax code",
      unitAmount: 100,
      currency: "usd",
    };
    expect(untaxed.taxCode).toBeUndefined();

    for (const product of PRODUCTS) expect(product.taxCode).toMatch(/^txcd_\d{8}$/);
  });

  it("refuses unknown products without calling Stripe", async () => {
    const buyer = await createSignedInUser("unknown-product@example.test");
    const calls = stubStripe(() => Response.json(session));
    const { context } = createAppContext();

    const result = await action(
      routeArgs(post("/dashboard", { intent: "checkout", productId: "not-a-product" }, buyer.cookie), context),
    );

    expect(result).toMatchObject({ init: { status: 400 } });
    expect(calls).toHaveLength(0);
  });

  it("explains when checkout isn't configured", async () => {
    const buyer = await createSignedInUser("unconfigured@example.test");
    const { context } = createAppContext(testEnv({ STRIPE_SECRET_KEY: "", STRIPE_WEBHOOK_SECRET: "" }));

    const result = await action(
      routeArgs(post("/dashboard", { intent: "checkout", productId: "example-product" }, buyer.cookie), context),
    );

    expect(result).toMatchObject({ init: { status: 503 } });
  });

  it("reports a Stripe failure without leaking it", async () => {
    const buyer = await createSignedInUser("stripe-down@example.test");
    stubStripe(() =>
      Response.json({ error: { type: "invalid_request_error", message: "No such thing" } }, { status: 400 }),
    );
    const { context } = createAppContext();

    const result = await action(
      routeArgs(post("/dashboard", { intent: "checkout", productId: "example-product" }, buyer.cookie), context),
    );

    expect(result).toMatchObject({ init: { status: 502 }, data: { error: "Couldn't start checkout. Try again." } });
  });
});
