import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { paymentRevocation, purchase, stripeEvent } from "~/db/schema";
import { hasPaidPurchase } from "~/lib/payments.server";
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
  session: { id: string; payment_status?: string; client_reference_id?: string | null; payment_intent?: string },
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

function eventJson(type: string, object: Record<string, unknown>, eventId: string): string {
  return JSON.stringify({
    id: eventId,
    object: "event",
    type,
    api_version: "2026-11-18.endive",
    created: 1_796_400_000,
    livemode: false,
    data: { object },
  });
}

function refundEvent(
  paymentIntent: string,
  options: { refunded?: boolean; metadata?: Record<string, string> } = {},
  eventId = `evt_test_${++eventCounter}`,
): string {
  return eventJson(
    "charge.refunded",
    {
      id: `ch_test_${eventCounter}`,
      object: "charge",
      amount: 500,
      amount_refunded: options.refunded === false ? 100 : 500,
      refunded: options.refunded ?? true,
      payment_intent: paymentIntent,
      metadata: options.metadata ?? { userId, productId: "example-product", appUrl: APP_URL },
    },
    eventId,
  );
}

function disputeClosedEvent(paymentIntent: string, status: string, eventId = `evt_test_${++eventCounter}`): string {
  return eventJson(
    "charge.dispute.closed",
    { id: `dp_test_${eventCounter}`, object: "dispute", status, charge: "ch_test_x", payment_intent: paymentIntent },
    eventId,
  );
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

describe("Stripe webhook: refunds and disputes", () => {
  async function revocationRow(paymentIntentId: string) {
    return createAppContext()
      .app.db.select()
      .from(paymentRevocation)
      .where(eq(paymentRevocation.paymentIntentId, paymentIntentId))
      .get();
  }

  async function paidFor() {
    return hasPaidPurchase(createAppContext().app.db, userId, "example-product");
  }

  it("revokes a paid purchase when its charge is fully refunded", async () => {
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_refund", payment_intent: "pi_r1" }));
    expect((await purchaseRow("cs_test_refund"))?.paymentIntentId).toBe("pi_r1");
    expect(await paidFor()).toBe(true);

    const response = await deliverSigned(refundEvent("pi_r1"));

    expect(response.status).toBe(200);
    expect((await purchaseRow("cs_test_refund"))?.status).toBe("refunded");
    expect(await paidFor()).toBe(false);
    expect(await revocationRow("pi_r1")).toMatchObject({ status: "refunded" });
  });

  it("keeps access after a partial refund", async () => {
    await deliverSigned(
      checkoutEvent("checkout.session.completed", { id: "cs_test_partial", payment_intent: "pi_p1" }),
    );
    await deliverSigned(refundEvent("pi_p1", { refunded: false }));
    expect((await purchaseRow("cs_test_partial"))?.status).toBe("paid");
    expect(await revocationRow("pi_p1")).toBeUndefined();
  });

  it("processes a redelivered refund event once", async () => {
    await deliverSigned(
      checkoutEvent("checkout.session.completed", { id: "cs_test_dup_ref", payment_intent: "pi_d1" }),
    );

    // First delivery: a partial refund, which changes nothing.
    const first = await deliverSigned(refundEvent("pi_d1", { refunded: false }, "evt_dup_refund"));
    expect(await first.json()).toEqual({ received: true, duplicate: false });

    // Same event id, now claiming a full refund: proof that the redelivery is skipped.
    const again = await deliverSigned(refundEvent("pi_d1", {}, "evt_dup_refund"));
    expect(await again.json()).toEqual({ received: true, duplicate: true });
    expect((await purchaseRow("cs_test_dup_ref"))?.status).toBe("paid");
    expect(await revocationRow("pi_d1")).toBeUndefined();

    // A real full refund, delivered twice, revokes once and leaves one revocation record.
    await deliverSigned(refundEvent("pi_d1", {}, "evt_full_refund"));
    const twice = await deliverSigned(refundEvent("pi_d1", {}, "evt_full_refund"));
    expect(await twice.json()).toEqual({ received: true, duplicate: true });
    expect((await purchaseRow("cs_test_dup_ref"))?.status).toBe("refunded");
    expect(await revocationRow("pi_d1")).toMatchObject({ stripeEventId: "evt_full_refund" });
  });

  it("ignores refunds of another app's payments", async () => {
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_mine", payment_intent: "pi_mine" }));

    // Another app's PaymentIntent metadata: skipped outright, nothing recorded.
    const otherApp = refundEvent("pi_mine", { metadata: { appUrl: "https://other-app.example.test" } });
    expect((await deliverSigned(otherApp)).status).toBe(200);
    expect((await purchaseRow("cs_test_mine"))?.status).toBe("paid");
    expect(await revocationRow("pi_mine")).toBeUndefined();

    // No metadata and a PaymentIntent this app never saw: no purchase of this app changes.
    expect((await deliverSigned(refundEvent("pi_someone_else", { metadata: {} }))).status).toBe(200);
    expect((await purchaseRow("cs_test_mine"))?.status).toBe("paid");
  });

  it("handles a refund that arrives before its checkout.session.completed", async () => {
    await deliverSigned(refundEvent("pi_early"));
    expect(await revocationRow("pi_early")).toMatchObject({ status: "refunded" });

    await deliverSigned(
      checkoutEvent("checkout.session.completed", { id: "cs_test_early", payment_intent: "pi_early" }),
    );
    expect((await purchaseRow("cs_test_early"))?.status).toBe("refunded");
    expect(await paidFor()).toBe(false);

    // Delayed payment: the refund lands between completed (unpaid) and async_payment_succeeded.
    await deliverSigned(
      checkoutEvent("checkout.session.completed", {
        id: "cs_test_early_async",
        payment_status: "unpaid",
        payment_intent: "pi_early_async",
      }),
    );
    await deliverSigned(refundEvent("pi_early_async"));
    await deliverSigned(
      checkoutEvent("checkout.session.async_payment_succeeded", {
        id: "cs_test_early_async",
        payment_intent: "pi_early_async",
      }),
    );
    expect((await purchaseRow("cs_test_early_async"))?.status).toBe("refunded");
  });

  it("never moves a refunded purchase back", async () => {
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_final", payment_intent: "pi_f1" }));
    await deliverSigned(refundEvent("pi_f1"));
    for (const type of CHECKOUT_EVENTS) {
      await deliverSigned(checkoutEvent(type, { id: "cs_test_final", payment_intent: "pi_f1" }));
    }
    await deliverSigned(disputeClosedEvent("pi_f1", "lost"));
    expect((await purchaseRow("cs_test_final"))?.status).toBe("refunded");
  });

  it("revokes a purchase whose dispute was lost, and keeps one whose dispute was won", async () => {
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_lost", payment_intent: "pi_lost" }));
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_won", payment_intent: "pi_won" }));

    await deliverSigned(disputeClosedEvent("pi_lost", "lost"));
    await deliverSigned(disputeClosedEvent("pi_won", "won"));
    await deliverSigned(disputeClosedEvent("pi_won", "warning_closed"));

    expect((await purchaseRow("cs_test_lost"))?.status).toBe("charged_back");
    expect((await purchaseRow("cs_test_won"))?.status).toBe("paid");
    expect(await revocationRow("pi_won")).toBeUndefined();
  });

  it("revokes a Managed Payments purchase (session shaped like a real preview event)", async () => {
    // The fields of a real checkout.session.completed under Managed Payments (API 2026-11-18.endive), with made-up
    // ids and no personal data: payment_intent is a plain id, and Stripe adds an invoice and Stripe-side tax.
    const session = {
      id: "cs_test_managed_real",
      object: "checkout.session",
      mode: "payment",
      status: "complete",
      payment_status: "paid",
      payment_intent: "pi_3TestManagedReal01",
      invoice: "in_1TestManagedReal01",
      invoice_creation: { enabled: true, invoice_data: { issuer: { type: "stripe" } } },
      managed_payments: { enabled: true },
      automatic_tax: { enabled: true, liability: { type: "stripe" }, provider: "stripe", status: "complete" },
      customer: "cus_TestManagedReal",
      client_reference_id: userId,
      metadata: { appUrl: APP_URL, productId: "example-product", userId },
      amount_total: 500,
      currency: "usd",
      payment_method_types: ["card", "cashapp"],
      adaptive_pricing: { enabled: true },
      ui_mode: "hosted_page",
      success_url: `${APP_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    };
    await deliverSigned(eventJson("checkout.session.completed", session, "evt_test_managed_real"));
    expect(await purchaseRow("cs_test_managed_real")).toMatchObject({
      status: "paid",
      paymentIntentId: "pi_3TestManagedReal01",
    });

    // The real dashboard refund: the charge's metadata is empty (no appUrl), so only the PaymentIntent can match it.
    const charge = {
      id: "ch_3TestManagedReal01",
      object: "charge",
      created: 1_796_492_506,
      amount: 500,
      amount_captured: 500,
      amount_refunded: 500,
      refunded: true,
      status: "succeeded",
      currency: "usd",
      payment_intent: "pi_3TestManagedReal01",
      metadata: {},
      customer: "cus_TestManagedReal",
      application: null,
      on_behalf_of: null,
      transfer_data: null,
      source_transfer: null,
      destination: null,
      transfer_group: null,
      order: null,
      payment_method_details: { type: "card" },
    };
    const refund = JSON.parse(eventJson("charge.refunded", charge, "evt_test_managed_refund")) as Record<
      string,
      unknown
    > & { data: Record<string, unknown> };
    refund.data.previous_attributes = { amount_refunded: 0, refunded: false };
    refund.request = { id: "req_TestDashboardRefund", idempotency_key: null };

    const response = await deliverSigned(JSON.stringify(refund));
    expect(await response.json()).toEqual({ received: true, duplicate: false });
    expect((await purchaseRow("cs_test_managed_real"))?.status).toBe("refunded");
    expect(await revocationRow("pi_3TestManagedReal01")).toMatchObject({
      status: "refunded",
      stripeEventId: "evt_test_managed_refund",
    });
    expect(await paidFor()).toBe(false);
  });

  it("records the PaymentIntent of a purchase that is already paid", async () => {
    // Paid without a PaymentIntent on record (as code from before payment_intent_id left it), then a later event
    // for the same session carries one: the status stays, the PaymentIntent is filled in, and a refund matches.
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_backfill" }));
    expect((await purchaseRow("cs_test_backfill"))?.paymentIntentId).toBeNull();
    await deliverSigned(
      checkoutEvent("checkout.session.completed", { id: "cs_test_backfill", payment_intent: "pi_backfill" }),
    );
    expect(await purchaseRow("cs_test_backfill")).toMatchObject({ status: "paid", paymentIntentId: "pi_backfill" });

    await deliverSigned(refundEvent("pi_backfill"));
    expect((await purchaseRow("cs_test_backfill"))?.status).toBe("refunded");
  });

  it("warns, and still answers 200, when a refund or lost dispute matches no purchase", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await deliverSigned(refundEvent("pi_nobody", { metadata: {} }, "evt_unmatched_refund"));
    expect(response.status).toBe(200);
    await deliverSigned(disputeClosedEvent("pi_nobody_dispute", "lost", "evt_unmatched_dispute"));
    expect(warn.mock.calls.map(([entry]) => entry as Record<string, unknown>)).toEqual([
      expect.objectContaining({
        level: "warn",
        event: "stripe.webhook.revocation_unmatched",
        eventId: "evt_unmatched_refund",
        paymentIntentId: "pi_nobody",
      }),
      expect.objectContaining({ event: "stripe.webhook.revocation_unmatched", eventId: "evt_unmatched_dispute" }),
    ]);

    // A refund that finds its purchase, and one for another app, don't warn.
    warn.mockClear();
    await deliverSigned(checkoutEvent("checkout.session.completed", { id: "cs_test_matched", payment_intent: "pi_m" }));
    await deliverSigned(refundEvent("pi_m"));
    await deliverSigned(refundEvent("pi_other", { metadata: { appUrl: "https://other-app.example.test" } }));
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("ignores refunds of charges without a PaymentIntent", async () => {
    const payload = JSON.parse(refundEvent("unused")) as { data: { object: Record<string, unknown> } };
    payload.data.object.payment_intent = null;
    expect((await deliverSigned(JSON.stringify(payload))).status).toBe(200);
  });
});
