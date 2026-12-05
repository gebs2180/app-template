/**
 * Checkout and webhook processing.
 *
 * Idempotency: Stripe delivers events at least once, sometimes concurrently and out of order. Each event is recorded
 * in `stripe_event` (keyed on the event id) in the same atomic D1 batch as its effects, and every effect is an
 * idempotent upsert. A redelivered event is skipped; a failed batch records nothing, so Stripe's retry runs it again.
 * Put external side effects (emails, API calls) on a Queue keyed on the event id instead of in the batch.
 */
import { and, desc, eq, ne, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type Stripe from "stripe";

import type { Database } from "../db/client.server";
import { purchase, stripeEvent, user, type PurchaseStatus } from "../db/schema";
import { log } from "./log.server";
import type { Product } from "./products";
import type { CheckoutEventType } from "./stripe-events";

export async function createCheckoutSession(options: {
  stripe: Stripe;
  db: Database;
  appUrl: string;
  product: Product;
  customer: { id: string; email: string };
}): Promise<string> {
  const { stripe, db, appUrl, product, customer } = options;
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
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
    // appUrl marks the session as this app's (and this environment's): see effectsFor.
    metadata: { userId: customer.id, productId: product.id, appUrl },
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

  log.info("stripe.checkout.created", { checkoutSessionId: session.id, productId: product.id });
  return session.url;
}

/** Upserts a purchase from a Checkout Session without ever downgrading a paid purchase. */
function upsertPurchase(
  db: Database,
  session: Stripe.Checkout.Session,
  status: PurchaseStatus,
  onlyIf: SQL | undefined,
) {
  const reference = session.client_reference_id ?? session.metadata?.userId ?? null;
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
    })
    .onConflictDoUpdate({
      target: purchase.id,
      set: { status, amountTotal: session.amount_total, currency: session.currency, updatedAt: new Date() },
      setWhere: onlyIf,
    });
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

function effectsFor(db: Database, event: Stripe.Event, appUrl: string): BatchItem<"sqlite">[] {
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
        return [];
      }
      return [checkoutEffect(db, event.type, session)];
    }
    default:
      return [];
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
  await db.batch([record, ...effectsFor(db, event, appUrl)]);
  log.info("stripe.webhook.processed", { eventId: event.id, eventType: event.type });
  return { duplicate: false };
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
