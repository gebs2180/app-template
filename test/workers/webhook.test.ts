import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { purchase, stripeEvent } from "~/db/schema";
import { CHECKOUT_EVENTS } from "~/lib/stripe-events";
import { createStripe } from "~/lib/stripe.server";
import { action, loader } from "~/routes/api.stripe-webhook";

import { APP_URL, createAppContext, createSignedInUser, routeArgs, testEnv } from "./helpers";

const WEBHOOK_PATH = "/api/stripe/webhook";
const stripe = createStripe({
  secretKey: env.STRIPE_SECRET_KEY,
  webhookSecret: env.STRIPE_WEBHOOK_SECRET,
  mode: "test",
});

let sessionCounter = 0;
let eventCounter = 0;
let userId: string;

beforeEach(async () => {
  sessionCounter += 1;
  userId = (await createSignedInUser(`buyer${sessionCounter}@example.test`)).id;
});

function checkoutEvent(
  type: string,
  session: { id: string; payment_status?: string; client_reference_id?: string | null },
  eventId = `evt_test_${++eventCounter}`,
): string {
  return JSON.stringify({
    id: eventId,
    object: "event",
    type,
    api_version: "2026-11-18.endive",
    created: 1_796_400_000,
    livemode: false,
    data: {
      object: {
        object: "checkout.session",
        amount_total: 500,
        currency: "usd",
        payment_status: "paid",
        client_reference_id: userId,
        metadata: { userId, productId: "example-product", appUrl: APP_URL },
        ...session,
      },
    },
  });
}

async function signature(payload: string, secret = env.STRIPE_WEBHOOK_SECRET): Promise<string> {
  return stripe.webhooks.generateTestHeaderStringAsync({ payload, secret });
}

async function deliver(payload: string, headers: Record<string, string>, appEnv = testEnv()): Promise<Response> {
  const { context } = createAppContext(appEnv);
  const request = new Request(`${APP_URL}${WEBHOOK_PATH}`, { method: "POST", body: payload, headers });
  return action(routeArgs(request, context));
}

async function deliverSigned(payload: string): Promise<Response> {
  return deliver(payload, { "Stripe-Signature": await signature(payload), "Content-Type": "application/json" });
}

async function purchaseRow(id: string) {
  return createAppContext().app.db.select().from(purchase).where(eq(purchase.id, id)).get();
}

describe("Stripe webhook: signatures", () => {
  it("rejects a request without a signature", async () => {
    const response = await deliver(checkoutEvent("checkout.session.completed", { id: "cs_test_nosig" }), {});
    expect(response.status).toBe(400);
  });

  it("rejects a signature made with another secret", async () => {
    const payload = checkoutEvent("checkout.session.completed", { id: "cs_test_wrongsecret" });
    const wrong = await signature(payload, ["whsec", "someOtherSecret0000"].join("_"));
    const response = await deliver(payload, { "Stripe-Signature": wrong });
    expect(response.status).toBe(400);
    expect(await purchaseRow("cs_test_wrongsecret")).toBeUndefined();
  });

  it("rejects a body changed after signing", async () => {
    const payload = checkoutEvent("checkout.session.completed", { id: "cs_test_tampered" });
    const header = await signature(payload);
    const tampered = payload.replace('"amount_total":500', '"amount_total":1');
    const response = await deliver(tampered, { "Stripe-Signature": header });
    expect(response.status).toBe(400);
    expect(await purchaseRow("cs_test_tampered")).toBeUndefined();
  });

  it("rejects an old signature (replay)", async () => {
    const payload = checkoutEvent("checkout.session.completed", { id: "cs_test_replay" });
    const header = await stripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret: env.STRIPE_WEBHOOK_SECRET,
      timestamp: Math.floor(Date.now() / 1000) - 60 * 60,
    });
    const response = await deliver(payload, { "Stripe-Signature": header });
    expect(response.status).toBe(400);
  });

  it("rejects oversized bodies before verifying them", async () => {
    const response = await deliver("x".repeat(600 * 1024), { "Stripe-Signature": "t=1,v1=abc" });
    expect(response.status).toBe(413);
  });

  it("stops reading an oversized body that has no Content-Length", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 1_000) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const { context } = createAppContext();
    const request = new Request(`${APP_URL}${WEBHOOK_PATH}`, {
      method: "POST",
      body,
      headers: { "Stripe-Signature": "t=1,v1=abc" },
    });
    expect(request.headers.get("Content-Length")).toBeNull();
    const response = await action(routeArgs(request, context));
    expect(response.status).toBe(413);
    // 512 KiB is 8 chunks of 64 KiB: reading stops at the 9th, not after all 1,000.
    expect(pulled).toBeLessThan(20);
  });

  it("answers 503 when Stripe isn't configured", async () => {
    const payload = checkoutEvent("checkout.session.completed", { id: "cs_test_unconfigured" });
    const unconfigured = testEnv({ STRIPE_SECRET_KEY: "", STRIPE_WEBHOOK_SECRET: "" });
    const response = await deliver(payload, { "Stripe-Signature": await signature(payload) }, unconfigured);
    expect(response.status).toBe(503);
  });

  it("answers GET with 405", () => {
    expect(loader().status).toBe(405);
  });
});

describe("Stripe webhook: processing", () => {
  it("marks a completed checkout as paid and records the event", async () => {
    const payload = checkoutEvent("checkout.session.completed", { id: "cs_test_paid" }, "evt_test_paid");
    const response = await deliverSigned(payload);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, duplicate: false });
    expect(await purchaseRow("cs_test_paid")).toMatchObject({
      status: "paid",
      userId,
      productId: "example-product",
      amountTotal: 500,
      currency: "usd",
    });
    const recorded = await createAppContext()
      .app.db.select()
      .from(stripeEvent)
      .where(eq(stripeEvent.id, "evt_test_paid"))
      .get();
    expect(recorded).toMatchObject({ type: "checkout.session.completed", livemode: false });
  });

  it("acts on every event in CHECKOUT_EVENTS (the list stripe listen and the dashboard subscribe to)", async () => {
    for (const type of CHECKOUT_EVENTS) {
      const id = `cs_test_each_${type.replaceAll(".", "_")}`;
      const response = await deliverSigned(checkoutEvent(type, { id, payment_status: "unpaid" }));
      expect(response.status).toBe(200);
      expect(await purchaseRow(id), `${type} left no purchase`).toBeDefined();
    }
  });

  it("processes a redelivered event once", async () => {
    const first = checkoutEvent(
      "checkout.session.completed",
      { id: "cs_test_dup", payment_status: "unpaid" },
      "evt_dup",
    );
    expect(await (await deliverSigned(first)).json()).toEqual({ received: true, duplicate: false });
    expect((await purchaseRow("cs_test_dup"))?.status).toBe("pending");

    // Same event id with a different body: proof that the second delivery changes nothing.
    const again = checkoutEvent("checkout.session.completed", { id: "cs_test_dup", payment_status: "paid" }, "evt_dup");
    expect(await (await deliverSigned(again)).json()).toEqual({ received: true, duplicate: true });
    expect((await purchaseRow("cs_test_dup"))?.status).toBe("pending");
  });

  it("never downgrades a paid purchase", async () => {
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_keep" }));
    await deliverSigned(checkoutEvent("checkout.session.async_payment_failed", { id: "cs_test_keep" }));
    await deliverSigned(checkoutEvent("checkout.session.expired", { id: "cs_test_keep" }));
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_keep", payment_status: "unpaid" }));
    expect((await purchaseRow("cs_test_keep"))?.status).toBe("paid");
  });

  it("follows a delayed payment through to paid or failed, in any order", async () => {
    await deliverSigned(
      checkoutEvent("checkout.session.completed", { id: "cs_test_async_ok", payment_status: "unpaid" }),
    );
    expect((await purchaseRow("cs_test_async_ok"))?.status).toBe("pending");
    await deliverSigned(checkoutEvent("checkout.session.async_payment_succeeded", { id: "cs_test_async_ok" }));
    expect((await purchaseRow("cs_test_async_ok"))?.status).toBe("paid");

    // The failure arrives before the completion event.
    await deliverSigned(checkoutEvent("checkout.session.async_payment_failed", { id: "cs_test_async_fail" }));
    await deliverSigned(
      checkoutEvent("checkout.session.completed", { id: "cs_test_async_fail", payment_status: "unpaid" }),
    );
    expect((await purchaseRow("cs_test_async_fail"))?.status).toBe("failed");
  });

  it("expires only purchases that are still pending", async () => {
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_exp", payment_status: "unpaid" }));
    await deliverSigned(checkoutEvent("checkout.session.expired", { id: "cs_test_exp" }));
    expect((await purchaseRow("cs_test_exp"))?.status).toBe("expired");
  });

  it("still records a purchase whose user no longer exists", async () => {
    const payload = checkoutEvent("checkout.session.completed", { id: "cs_test_nouser", client_reference_id: "gone" });
    const response = await deliverSigned(payload.replaceAll(userId, "gone"));
    expect(response.status).toBe(200);
    expect(await purchaseRow("cs_test_nouser")).toMatchObject({ status: "paid", userId: null });
  });

  it("ignores Checkout Sessions created by another app or environment", async () => {
    const otherApp = checkoutEvent("checkout.session.completed", { id: "cs_test_other_app" }).replace(
      `"appUrl":"${APP_URL}"`,
      '"appUrl":"https://other-app.example.test"',
    );
    const response = await deliverSigned(otherApp);
    expect(response.status).toBe(200);
    expect(await purchaseRow("cs_test_other_app")).toBeUndefined();

    const noMetadata = JSON.stringify({
      ...(JSON.parse(checkoutEvent("checkout.session.completed", { id: "cs_test_no_metadata" })) as object),
      data: { object: { id: "cs_test_no_metadata", object: "checkout.session", payment_status: "paid" } },
    });
    expect((await deliverSigned(noMetadata)).status).toBe(200);
    expect(await purchaseRow("cs_test_no_metadata")).toBeUndefined();
  });

  it("acknowledges event types it doesn't handle", async () => {
    const payload = JSON.stringify({
      id: "evt_test_other",
      object: "event",
      type: "customer.created",
      created: 1_796_400_000,
      livemode: false,
      data: { object: { id: "cus_test_1", object: "customer" } },
    });
    const response = await deliverSigned(payload);
    expect(response.status).toBe(200);
  });
});
