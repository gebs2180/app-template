/**
 * Checkout and webhook processing.
 *
 * Idempotency: Stripe delivers events at least once, sometimes concurrently and out of order. Each event is recorded
 * in `stripe_event` (keyed on the event id) in the same atomic D1 batch as its effects, and every effect is an
 * idempotent upsert. A redelivered event is skipped; a failed batch records nothing, so Stripe's retry runs it again.
 * Put external side effects (emails, API calls) on a Queue keyed on the event id instead of in the batch.
 *
 * Status moves only forward: pending → paid | failed | expired, and paid → refunded | charged_back. A purchase that
 * is paid never goes back to pending, failed or expired, and a refunded or charged-back purchase never changes again.
 */
import { and, desc, eq, exists, isNull, ne, notInArray, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type Stripe from "stripe";

import type { Database } from "../db/client.server";
import {
  paymentRevocation,
  purchase,
  REVOKED_STATUSES,
  stripeEvent,
  user,
  type PurchaseStatus,
  type RevokedStatus,
} from "../db/schema";
import { log, serializeError } from "./log.server";
import { usesManagedPayments, type Product } from "./products";
import type { CheckoutEventType } from "./stripe-events";

export async function createCheckoutSession(options: {
  stripe: Stripe;
  db: Database;
  appUrl: string;
  product: Product;
  customer: { id: string; email: string };
}): Promise<string> {
  const { stripe, db, appUrl, product, customer } = options;
  const managedPayments = usesManagedPayments(product);
  // appUrl marks the session as this app's (and this environment's): see effectsFor.
  const metadata = { userId: customer.id, productId: product.id, appUrl };
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    // Set on every session so the account's dashboard default never decides. With it on, Checkout refuses
    // automatic_tax, tax_id_collection, payment_method_types, shipping and statement-descriptor options
    // (https://docs.stripe.com/payments/managed-payments/update-checkout): don't add those here.
    managed_payments: { enabled: managedPayments },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: product.currency,
          unit_amount: product.unitAmount,
          // Stripe Tax and Managed Payments need a tax code on every product; without one Checkout fails when they
          // are on ("product tax code is missing").
          product_data: { name: product.name, description: product.description, tax_code: product.taxCode },
        },
      },
    ],
    client_reference_id: customer.id,
    customer_email: customer.email,
    metadata,
    // The same metadata on the PaymentIntent, so the payment (and its refunds) can be traced to this app in the
    // dashboard. The webhook doesn't depend on it: refunds find their purchase through the PaymentIntent id.
    payment_intent_data: { metadata },
    success_url: `${appUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${appUrl}/dashboard?checkout=cancelled`,
  });
  if (!session.url) throw new Error("Stripe returned a Checkout Session without a URL");

  await db
    .insert(purchase)
    .values({
      id: session.id,
      userId: customer.id,
      productId: product.id,
      amountTotal: session.amount_total,
      currency: session.currency,
      status: "pending",
    })
    .onConflictDoNothing();

  log.info("stripe.checkout.created", { checkoutSessionId: session.id, productId: product.id, managedPayments });
  return session.url;
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  return typeof value === "string" ? value : (value?.id ?? null);
}

const notRevoked = notInArray(purchase.status, [...REVOKED_STATUSES]);

/**
 * Upserts a purchase from a Checkout Session without ever downgrading a paid purchase. `onlyIf` limits which
 * existing rows it may update; a refunded or charged-back row is never updated.
 */
function upsertPurchase(
  db: Database,
  session: Stripe.Checkout.Session,
  status: PurchaseStatus,
  onlyIf: SQL | undefined,
) {
  const reference = session.client_reference_id ?? session.metadata?.userId ?? null;
  const paymentIntentId = idOf(session.payment_intent);
  return db
    .insert(purchase)
    .values({
      id: session.id,
      // Link to the user only if they still exist, so a deleted account can't make the insert fail forever.
      userId: reference ? sql`(select ${user.id} from ${user} where ${user.id} = ${reference})` : null,
      productId: session.metadata?.productId ?? "unknown",
      amountTotal: session.amount_total,
      currency: session.currency,
      status,
      paymentIntentId,
    })
    .onConflictDoUpdate({
      target: purchase.id,
      set: {
        status,
        amountTotal: session.amount_total,
        currency: session.currency,
        ...(paymentIntentId ? { paymentIntentId } : {}),
        updatedAt: new Date(),
      },
      setWhere: onlyIf ? and(onlyIf, notRevoked) : notRevoked,
    });
}

/**
 * Applies a recorded revocation (if there is one) to the purchase paid through this PaymentIntent. Runs after
 * every refund or dispute effect and after every Checkout effect, so the order the events arrive in doesn't matter.
 */
function applyRevocation(db: Database, paymentIntentId: string) {
  const revocation = db
    .select({ status: paymentRevocation.status })
    .from(paymentRevocation)
    .where(eq(paymentRevocation.paymentIntentId, paymentIntentId));
  return db
    .update(purchase)
    .set({ status: sql`(${revocation})`, updatedAt: new Date() })
    .where(and(eq(purchase.paymentIntentId, paymentIntentId), notRevoked, exists(revocation)));
}

function checkoutEffects(db: Database, type: CheckoutEventType, session: Stripe.Checkout.Session) {
  const effects: BatchItem<"sqlite">[] = [checkoutEffect(db, type, session)];
  const paymentIntentId = idOf(session.payment_intent);
  if (paymentIntentId) {
    // The upsert leaves a row alone when its status must not change (already paid, say), so record the
    // PaymentIntent separately: refunds find their purchase through it.
    effects.push(
      db
        .update(purchase)
        .set({ paymentIntentId })
        .where(and(eq(purchase.id, session.id), isNull(purchase.paymentIntentId))),
    );
    // A refund or lost dispute that arrived before this event is waiting in payment_revocation.
    effects.push(applyRevocation(db, paymentIntentId));
  }
  return effects;
}

function checkoutEffect(db: Database, type: CheckoutEventType, session: Stripe.Checkout.Session) {
  switch (type) {
    case "checkout.session.completed":
      // "unpaid" means a delayed method (e.g. a bank debit): the result comes later as async_payment_succeeded or
      // async_payment_failed. That later event can arrive first, so only create or refresh a pending row here.
      if (session.payment_status === "unpaid") {
        return upsertPurchase(db, session, "pending", eq(purchase.status, "pending"));
      }
      // "paid" (or "no_payment_required"): the purchase is complete.
      return upsertPurchase(db, session, "paid", ne(purchase.status, "paid"));
    case "checkout.session.async_payment_succeeded":
      return upsertPurchase(db, session, "paid", undefined);
    case "checkout.session.async_payment_failed":
      return upsertPurchase(db, session, "failed", ne(purchase.status, "paid"));
    case "checkout.session.expired":
      return upsertPurchase(db, session, "expired", eq(purchase.status, "pending"));
  }
}

/**
 * Records that the payment behind `paymentIntentId` was fully refunded or charged back, and revokes its purchase.
 * The revocation is keyed on the PaymentIntent and recorded first, so a refund that arrives before the Checkout
 * event still wins once that event lands.
 */
function revocationEffects(
  db: Database,
  event: Stripe.Event,
  appUrl: string,
  source: { paymentIntent: string | Stripe.PaymentIntent | null; metadata?: Stripe.Metadata | null },
  status: RevokedStatus,
): Plan {
  const paymentIntentId = idOf(source.paymentIntent);
  if (!paymentIntentId) {
    // Not a PaymentIntent payment, so not from Checkout: nothing of this app's to revoke.
    log.info("stripe.webhook.no_payment_intent", { eventId: event.id, eventType: event.type });
    return NOTHING;
  }
  // Checkout copies payment_intent_data.metadata onto the PaymentIntent; when the event carries it, use it to skip
  // other apps' payments early. Without it, the PaymentIntent id alone decides: no purchase of this app has it.
  const otherApp = source.metadata?.appUrl;
  if (otherApp !== undefined && otherApp !== appUrl) {
    log.info("stripe.webhook.other_app", { eventId: event.id, paymentIntentId });
    return NOTHING;
  }
  return {
    effects: [
      db
        .insert(paymentRevocation)
        .values({ paymentIntentId, status, stripeEventId: event.id })
        .onConflictDoNothing({ target: paymentRevocation.paymentIntentId }),
      applyRevocation(db, paymentIntentId),
    ],
    revokes: paymentIntentId,
  };
}

/** What an event changes, and the PaymentIntent it revokes (if it does), for the unmatched-revocation check. */
interface Plan {
  effects: BatchItem<"sqlite">[];
  revokes?: string;
}

const NOTHING: Plan = { effects: [] };

function effectsFor(db: Database, event: Stripe.Event, appUrl: string): Plan {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired": {
      const session = event.data.object;
      // Stripe sends every event on the account to every endpoint, and one account serves several apps and
      // environments (`stripe listen` forwards all of them too). Only sessions this app created count.
      if (session.metadata?.appUrl !== appUrl) {
        log.info("stripe.webhook.other_app", { eventId: event.id, checkoutSessionId: session.id });
        return NOTHING;
      }
      return { effects: checkoutEffects(db, event.type, session) };
    }
    case "charge.refunded": {
      const charge = event.data.object;
      // Sent for partial refunds too; `refunded` turns true only once the whole charge is refunded. A partial
      // refund (a goodwill credit, say) keeps access. Sent when the refund is created: if it later fails (rare,
      // e.g. a closed card), the purchase stays refunded, and restoring access is a manual fix.
      if (!charge.refunded) {
        log.info("stripe.webhook.partial_refund", { eventId: event.id, chargeId: charge.id });
        return NOTHING;
      }
      return revocationEffects(
        db,
        event,
        appUrl,
        { paymentIntent: charge.payment_intent, metadata: charge.metadata },
        "refunded",
      );
    }
    case "charge.dispute.closed": {
      const dispute = event.data.object;
      // "lost": the buyer won and the money went back to them. "won" and "warning_closed" keep access.
      if (dispute.status !== "lost") return NOTHING;
      return revocationEffects(db, event, appUrl, { paymentIntent: dispute.payment_intent }, "charged_back");
    }
    default:
      return NOTHING;
  }
}

export interface ProcessResult {
  duplicate: boolean;
}

/** `appUrl` is this app's origin (config.appUrl): events for Checkout Sessions other apps created are ignored. */
export async function processStripeEvent(db: Database, event: Stripe.Event, appUrl: string): Promise<ProcessResult> {
  const seen = await db.select({ id: stripeEvent.id }).from(stripeEvent).where(eq(stripeEvent.id, event.id)).get();
  if (seen) {
    log.info("stripe.webhook.duplicate", { eventId: event.id, eventType: event.type });
    return { duplicate: true };
  }

  const record = db
    .insert(stripeEvent)
    .values({
      id: event.id,
      type: event.type,
      livemode: event.livemode,
      stripeCreatedAt: new Date(event.created * 1000),
    })
    .onConflictDoNothing();

  // D1 runs a batch as one transaction: the event record and its effects commit together or not at all.
  const { effects, revokes } = effectsFor(db, event, appUrl);
  await db.batch([record, ...effects]);
  log.info("stripe.webhook.processed", { eventId: event.id, eventType: event.type, effects: effects.length });
  if (revokes) {
    // The batch has committed: a failed check must not turn into a 500 (the retry would only be skipped).
    await warnIfUnmatched(db, event, revokes).catch((error: unknown) => {
      log.warn("stripe.webhook.revocation_check_failed", { eventId: event.id, error: serializeError(error) });
    });
  }
  return { duplicate: false };
}

/**
 * A full refund or lost dispute that no purchase has the PaymentIntent of. The revocation is recorded and applies
 * if the Checkout event comes later, so this is usually a refund that arrived first. Otherwise it is another app's
 * payment whose event carried no appUrl (disputes never do), or a purchase recorded without its PaymentIntent (by
 * code from before payment_intent_id existed): check the PaymentIntent in the dashboard.
 *
 * The webhook still answers 200. Every app and environment on the account receives every refund, so failing here
 * would make Stripe retry other apps' refunds for days (and eventually disable the endpoint), and a retry can't
 * find a purchase that isn't there.
 */
async function warnIfUnmatched(db: Database, event: Stripe.Event, paymentIntentId: string) {
  const match = await db
    .select({ id: purchase.id })
    .from(purchase)
    .where(eq(purchase.paymentIntentId, paymentIntentId))
    .get();
  if (!match) {
    log.warn("stripe.webhook.revocation_unmatched", { eventId: event.id, eventType: event.type, paymentIntentId });
  }
}

/** Whether the user has a paid (not refunded or charged-back) purchase of the product: gate what it unlocks on this. */
export async function hasPaidPurchase(db: Database, userId: string, productId: string): Promise<boolean> {
  const row = await db
    .select({ id: purchase.id })
    .from(purchase)
    .where(and(eq(purchase.userId, userId), eq(purchase.productId, productId), eq(purchase.status, "paid")))
    .get();
  return row !== undefined;
}

export async function listPurchases(db: Database, userId: string) {
  return db
    .select({
      id: purchase.id,
      productId: purchase.productId,
      amountTotal: purchase.amountTotal,
      currency: purchase.currency,
      status: purchase.status,
      createdAt: purchase.createdAt,
    })
    .from(purchase)
    .where(eq(purchase.userId, userId))
    .orderBy(desc(purchase.createdAt))
    .limit(20);
}

export async function findPurchaseForUser(db: Database, userId: string, checkoutSessionId: string) {
  return db
    .select({
      id: purchase.id,
      status: purchase.status,
      amountTotal: purchase.amountTotal,
      currency: purchase.currency,
    })
    .from(purchase)
    .where(and(eq(purchase.id, checkoutSessionId), eq(purchase.userId, userId)))
    .get();
}
