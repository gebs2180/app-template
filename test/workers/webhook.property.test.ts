/**
 * Properties of Stripe webhook processing (app/lib/payments.server.ts), driven through the webhook route with
 * signed payloads against the local D1 database. The example tests in webhook.test.ts stay: these cover the
 * orders and repeats they can't enumerate.
 *
 * Stripe delivers each event at least once and in no promised order. For any set of Checkout Sessions, each with
 * a lifecycle Stripe can really produce (LIFECYCLES below, then refunds and disputes on the paid ones):
 *
 * 1. Redelivery changes nothing: with every event delivered 1 to 3 times, in any order, the stored purchases and
 *    revocations are the same as when each event is delivered once.
 * 2. Order doesn't matter: delivered in any order, every purchase ends in the status its lifecycle says
 *    (`expectedStatus`), and its amount is the session's amount: a refund never changes it or makes it negative.
 * 3. Other apps' events change nothing: events of another app on the same Stripe account (`metadata.appUrl`
 *    is another app's, or missing), mixed in anywhere, leave this app's purchases as they were.
 *
 * How to replay a failure from its seed: docs/property-tests.md.
 */
import { env } from "cloudflare:workers";
import { eq, inArray } from "drizzle-orm";
import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";

import { paymentRevocation, purchase, stripeEvent, type PurchaseStatus, type RevokedStatus } from "~/db/schema";
import { hasPaidPurchase } from "~/lib/payments.server";
import { createStripe } from "~/lib/stripe.server";
import { action } from "~/routes/api.stripe-webhook";

import { APP_URL, createAppContext, createSignedInUser, routeArgs } from "./helpers";
import { PROPERTY_TIMEOUT_MS, propertyRun } from "./property";

const OTHER_APP_URL = "https://other-app.example.test";
const stripe = createStripe({
  secretKey: env.STRIPE_SECRET_KEY,
  webhookSecret: env.STRIPE_WEBHOOK_SECRET,
  mode: "test",
});

/**
 * What can happen to one Checkout Session, as the events Stripe sends for it, in the order they happen:
 * - paid: `completed` with payment_status "paid" (a card).
 * - delayed_paid: `completed` "unpaid" (a bank debit), then `async_payment_succeeded`.
 * - delayed_failed: `completed` "unpaid", then `async_payment_failed`.
 * - delayed_pending: `completed` "unpaid", and the bank hasn't answered yet.
 * - expired: `expired`; the buyer never paid, so there is no PaymentIntent.
 */
const LIFECYCLES = ["paid", "delayed_paid", "delayed_failed", "delayed_pending", "expired"] as const;
type Lifecycle = (typeof LIFECYCLES)[number];

/** The most events one session can have: completed, async result, 2 partial refunds, won dispute, refund, lost dispute. */
const MAX_EVENTS = 7;

interface SessionPlan {
  lifecycle: Lifecycle;
  /** Cents. */
  amount: number;
  /** Checkout wrote its "pending" row before any event (the usual case), or the events are all there is. */
  pendingRow: boolean;
  /** False: the buyer's account was deleted before the events arrived. */
  hasUser: boolean;
  /** Paid sessions only, from here down. Partial refunds and won disputes keep the purchase paid. */
  partialRefunds: number;
  disputeWon: boolean;
  fullRefund: boolean;
  disputeLost: boolean;
  /** Whether the refunded charge carries this app's metadata (a dashboard refund's charge has none). */
  refundMetadata: boolean;
  /** For each event, a sort key per delivery: 1 to 3 deliveries, placed anywhere among the others. */
  deliveries: number[][];
}

const sessionPlan: fc.Arbitrary<SessionPlan> = fc.record({
  lifecycle: fc.constantFrom(...LIFECYCLES),
  amount: fc.integer({ min: 50, max: 10_000_000 }),
  pendingRow: fc.boolean(),
  hasUser: fc.boolean(),
  partialRefunds: fc.integer({ min: 0, max: 2 }),
  disputeWon: fc.boolean(),
  fullRefund: fc.boolean(),
  disputeLost: fc.boolean(),
  refundMetadata: fc.boolean(),
  deliveries: fc.array(fc.array(fc.nat(99), { minLength: 1, maxLength: 3 }), {
    minLength: MAX_EVENTS,
    maxLength: MAX_EVENTS,
  }),
});

const sessionPlans = fc.array(sessionPlan, { minLength: 1, maxLength: 3 });

const wasPaid = (plan: SessionPlan) => plan.lifecycle === "paid" || plan.lifecycle === "delayed_paid";

interface Ids {
  session: string;
  paymentIntent: string;
  product: string;
  event: (slot: number) => string;
}

interface PlannedEvent {
  id: string;
  payload: string;
  /** Sort keys of its deliveries. */
  deliveries: number[];
  /** Set on a full refund and a lost dispute: the status it revokes the purchase to. */
  revokes?: RevokedStatus;
}

let buyerId: string;
beforeAll(async () => {
  buyerId = (await createSignedInUser("property-buyer@example.test")).id;
});

/** Every case, and each of its worlds, gets its own ids: the database is shared by the whole file. */
let worldCount = 0;
function newIds(index: number): Ids {
  const tag = `prop${worldCount}_${index}`;
  return {
    session: `cs_test_${tag}`,
    paymentIntent: `pi_${tag}`,
    product: `product_${tag}`,
    event: (slot) => `evt_${tag}_${slot}`,
  };
}
function newWorld(plans: SessionPlan[]): Ids[] {
  worldCount += 1;
  return plans.map((_, index) => newIds(index));
}

function eventJson(id: string, type: string, object: Record<string, unknown>): string {
  return JSON.stringify({
    id,
    object: "event",
    type,
    api_version: "2026-11-18.endive",
    created: 1_796_400_000,
    livemode: false,
    data: { object },
  });
}

function sessionObject(plan: SessionPlan, ids: Ids, fields: Record<string, unknown>, appUrl: string | null = APP_URL) {
  const userId = plan.hasUser ? buyerId : "deleted-user";
  return {
    id: ids.session,
    object: "checkout.session",
    mode: "payment",
    amount_total: plan.amount,
    currency: "usd",
    client_reference_id: userId,
    payment_intent: plan.lifecycle === "expired" ? null : ids.paymentIntent,
    ...(appUrl === null ? {} : { metadata: { userId, productId: ids.product, appUrl } }),
    ...fields,
  };
}

function chargeObject(plan: SessionPlan, ids: Ids, refunded: number, metadata: Record<string, string>) {
  return {
    id: `ch_${ids.paymentIntent}`,
    object: "charge",
    amount: plan.amount,
    amount_refunded: refunded,
    refunded: refunded === plan.amount,
    payment_intent: ids.paymentIntent,
    metadata,
  };
}

function disputeObject(ids: Ids, status: string) {
  return {
    id: `dp_${ids.paymentIntent}`,
    object: "dispute",
    status,
    charge: `ch_${ids.paymentIntent}`,
    payment_intent: ids.paymentIntent,
  };
}

/** One session's events, in the order they happen. */
function eventsOf(plan: SessionPlan, ids: Ids): PlannedEvent[] {
  const events: PlannedEvent[] = [];
  const add = (type: string, object: Record<string, unknown>, revokes?: RevokedStatus) => {
    const slot = events.length;
    events.push({
      id: ids.event(slot),
      payload: eventJson(ids.event(slot), type, object),
      deliveries: plan.deliveries[slot] ?? [0],
      ...(revokes ? { revokes } : {}),
    });
  };
  const checkout = (type: string, paymentStatus: string) =>
    add(`checkout.session.${type}`, sessionObject(plan, ids, { payment_status: paymentStatus }));

  switch (plan.lifecycle) {
    case "paid":
      checkout("completed", "paid");
      break;
    case "delayed_paid":
      checkout("completed", "unpaid");
      checkout("async_payment_succeeded", "paid");
      break;
    case "delayed_failed":
      checkout("completed", "unpaid");
      checkout("async_payment_failed", "unpaid");
      break;
    case "delayed_pending":
      checkout("completed", "unpaid");
      break;
    case "expired":
      checkout("expired", "unpaid");
      break;
  }
  if (!wasPaid(plan)) return events;

  const metadata: Record<string, string> = plan.refundMetadata ? { productId: ids.product, appUrl: APP_URL } : {};
  for (let refund = 1; refund <= plan.partialRefunds; refund += 1) {
    // Each partial refund leaves at least one cent unrefunded.
    add("charge.refunded", chargeObject(plan, ids, Math.min(refund, plan.amount - 1), metadata));
  }
  if (plan.disputeWon) add("charge.dispute.closed", disputeObject(ids, "won"));
  if (plan.fullRefund) add("charge.refunded", chargeObject(plan, ids, plan.amount, metadata), "refunded");
  if (plan.disputeLost) add("charge.dispute.closed", disputeObject(ids, "lost"), "charged_back");
  return events;
}

/**
 * Every delivery of every event, in delivery order: sorted by its key, and by the order things happened where
 * keys tie. With all keys 0 (where fast-check shrinks to) it is each event once, in the order they happened.
 */
function deliveryOrder(events: PlannedEvent[], repeats: boolean): PlannedEvent[] {
  return events
    .flatMap((event, position) =>
      (repeats ? event.deliveries : event.deliveries.slice(0, 1)).map((key) => ({ event, key, position })),
    )
    .sort((a, b) => a.key - b.key || a.position - b.position)
    .map(({ event }) => event);
}

/** Each event once, in the order of its first delivery. */
function firstDeliveries(order: PlannedEvent[]): PlannedEvent[] {
  return [...new Set(order)];
}

async function deliver(event: PlannedEvent): Promise<{ status: number; duplicate?: boolean }> {
  const { context } = createAppContext();
  const signature = await stripe.webhooks.generateTestHeaderStringAsync({
    payload: event.payload,
    secret: env.STRIPE_WEBHOOK_SECRET,
  });
  const request = new Request(`${APP_URL}/api/stripe/webhook`, {
    method: "POST",
    body: event.payload,
    headers: { "Stripe-Signature": signature, "Content-Type": "application/json" },
  });
  const response = await action(routeArgs(request, context));
  const body: { duplicate?: boolean } = await response.json();
  return { status: response.status, duplicate: body.duplicate };
}

/** Delivers the events in order. Every delivery is answered 200; a repeat is answered as a duplicate. */
async function deliverAll(order: PlannedEvent[]) {
  const seen = new Set<string>();
  for (const event of order) {
    expect(await deliver(event), `delivery of ${event.id}`).toEqual({ status: 200, duplicate: seen.has(event.id) });
    seen.add(event.id);
  }
}

/** The "pending" rows Checkout wrote before any event, for the sessions that have one. */
async function insertPendingRows(plans: SessionPlan[], ids: Ids[]) {
  const { db } = createAppContext().app;
  for (const [index, plan] of plans.entries()) {
    if (!plan.pendingRow) continue;
    await db.insert(purchase).values({
      id: ids[index]!.session,
      userId: plan.hasUser ? buyerId : null,
      productId: ids[index]!.product,
      amountTotal: plan.amount,
      currency: "usd",
      status: "pending",
    });
  }
}

/**
 * What the database holds for each session, with the ids that differ between worlds taken out, so two worlds
 * built from the same plans compare equal exactly when they stored the same thing.
 */
async function stored(ids: Ids[]) {
  const { db } = createAppContext().app;
  const result = [];
  for (const id of ids) {
    const row = await db.select().from(purchase).where(eq(purchase.id, id.session)).get();
    const revocation = await db
      .select()
      .from(paymentRevocation)
      .where(eq(paymentRevocation.paymentIntentId, id.paymentIntent))
      .get();
    result.push({
      purchase: row
        ? {
            status: row.status,
            amountTotal: row.amountTotal,
            currency: row.currency,
            userId: row.userId,
            ownProduct: row.productId === id.product,
            paymentIntent: row.paymentIntentId === id.paymentIntent ? "own" : row.paymentIntentId,
          }
        : null,
      revocation: revocation
        ? { status: revocation.status, eventSlot: revocation.stripeEventId.replace(id.event(0).slice(0, -1), "") }
        : null,
    });
  }
  return result;
}

/**
 * The status a purchase must end in, whatever order its events arrived in. Only a full refund or a lost dispute
 * takes a paid purchase away, and the first of the two to arrive is the one recorded (a revoked purchase never
 * changes again).
 */
function expectedStatus(plan: SessionPlan, order: PlannedEvent[]): PurchaseStatus {
  switch (plan.lifecycle) {
    case "delayed_failed":
      return "failed";
    case "delayed_pending":
      return "pending";
    case "expired":
      return "expired";
    case "paid":
    case "delayed_paid":
      return order.find((event) => event.revokes)?.revokes ?? "paid";
  }
}

describe("Stripe webhook properties", () => {
  it(
    "stores the same purchases when every event is delivered 1 to 3 times as when each is delivered once",
    async () => {
      await fc.assert(
        fc.asyncProperty(sessionPlans, async (plans) => {
          const { db } = createAppContext().app;

          const repeatedIds = newWorld(plans);
          const repeated = plans.flatMap((plan, index) => eventsOf(plan, repeatedIds[index]!));
          await insertPendingRows(plans, repeatedIds);
          const order = deliveryOrder(repeated, true);
          await deliverAll(order);

          // The same events once each, in the order they first arrived above.
          const onceIds = newWorld(plans);
          const once = plans.flatMap((plan, index) => eventsOf(plan, onceIds[index]!));
          await insertPendingRows(plans, onceIds);
          await deliverAll(firstDeliveries(order).map((event) => once[repeated.indexOf(event)]!));

          expect(await stored(repeatedIds)).toEqual(await stored(onceIds));

          // Each event is recorded once, however often it came.
          const eventIds = repeated.map((event) => event.id);
          const recorded = await db
            .select({ id: stripeEvent.id })
            .from(stripeEvent)
            .where(inArray(stripeEvent.id, eventIds));
          expect(recorded.map((row) => row.id).sort()).toEqual([...eventIds].sort());
        }),
        propertyRun(50),
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    "ends every purchase in its lifecycle's status with the session's amount, whatever order the events arrive in",
    async () => {
      await fc.assert(
        fc.asyncProperty(sessionPlans, async (plans) => {
          const { db } = createAppContext().app;
          const ids = newWorld(plans);
          const perSession = plans.map((plan, index) => eventsOf(plan, ids[index]!));
          await insertPendingRows(plans, ids);
          const order = deliveryOrder(perSession.flat(), false);
          await deliverAll(order);

          const rows = await stored(ids);
          for (const [index, plan] of plans.entries()) {
            const status = expectedStatus(
              plan,
              order.filter((event) => perSession[index]!.includes(event)),
            );
            expect(rows[index]!.purchase, `session ${index}`).toEqual({
              status,
              // The amount paid, to the cent: no refund, partial or full, changes it.
              amountTotal: plan.amount,
              currency: "usd",
              userId: plan.hasUser ? buyerId : null,
              ownProduct: true,
              paymentIntent: plan.lifecycle === "expired" ? null : "own",
            });
            expect(rows[index]!.purchase!.amountTotal).toBeGreaterThanOrEqual(0);
            // Only "paid" unlocks the product.
            expect(await hasPaidPurchase(db, buyerId, ids[index]!.product)).toBe(plan.hasUser && status === "paid");
          }
        }),
        propertyRun(50),
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    "stores the same purchases with another app's events mixed in as without them",
    async () => {
      /** An event of another app on the same Stripe account, aimed as closely at one of this app's sessions as it can be. */
      const foreignEvent = fc.record({
        /** Which session it aims at (modulo the number of sessions). */
        target: fc.nat(2),
        kind: fc.constantFrom(
          "checkout_other_app",
          "checkout_no_metadata",
          "refund_other_app",
          "refund_unknown_payment",
          "dispute_unknown_payment",
        ),
        checkoutType: fc.constantFrom("completed", "async_payment_succeeded", "async_payment_failed", "expired"),
        paymentStatus: fc.constantFrom("paid", "unpaid"),
        /** Where it lands among this app's deliveries. */
        key: fc.nat(99),
      });

      await fc.assert(
        fc.asyncProperty(
          sessionPlans,
          fc.array(foreignEvent, { minLength: 1, maxLength: 6 }),
          async (plans, foreignPlans) => {
            const withIds = newWorld(plans);
            const own = plans.flatMap((plan, index) => eventsOf(plan, withIds[index]!));

            const foreign = foreignPlans.map((foreignPlan, number): PlannedEvent => {
              const index = foreignPlan.target % plans.length;
              const [plan, ids] = [plans[index]!, withIds[index]!];
              const id = `${ids.event(0)}_foreign_${number}`;
              const unknown = { ...ids, paymentIntent: `${ids.paymentIntent}_foreign_${number}` };
              const checkout = (appUrl: string | null) =>
                eventJson(
                  id,
                  `checkout.session.${foreignPlan.checkoutType}`,
                  // This app's own session id and PaymentIntent, a different amount: only appUrl says it's not ours.
                  sessionObject(
                    { ...plan, amount: plan.amount + 1 },
                    ids,
                    { payment_status: foreignPlan.paymentStatus },
                    appUrl,
                  ),
                );
              const payloads = {
                checkout_other_app: () => checkout(OTHER_APP_URL),
                checkout_no_metadata: () => checkout(null),
                // A full refund naming this app's PaymentIntent, with the other app's metadata on the charge.
                refund_other_app: () =>
                  eventJson(id, "charge.refunded", chargeObject(plan, ids, plan.amount, { appUrl: OTHER_APP_URL })),
                // Refunds and disputes without metadata can only be another app's if their PaymentIntent is.
                refund_unknown_payment: () =>
                  eventJson(id, "charge.refunded", chargeObject(plan, unknown, plan.amount, {})),
                dispute_unknown_payment: () => eventJson(id, "charge.dispute.closed", disputeObject(unknown, "lost")),
              };
              return { id, payload: payloads[foreignPlan.kind](), deliveries: [foreignPlan.key] };
            });

            await insertPendingRows(plans, withIds);
            await deliverAll(deliveryOrder([...own, ...foreign], false));

            // This app's events alone, in the same order.
            const withoutIds = newWorld(plans);
            const alone = plans.flatMap((plan, index) => eventsOf(plan, withoutIds[index]!));
            await insertPendingRows(plans, withoutIds);
            await deliverAll(deliveryOrder(alone, false));

            expect(await stored(withIds)).toEqual(await stored(withoutIds));
          },
        ),
        propertyRun(50),
      );
    },
    PROPERTY_TIMEOUT_MS,
  );
});
