/**
 * The Stripe events the webhook acts on. Every other event type is acknowledged and ignored.
 *
 * The Stripe webhook endpoint (dashboard) and `stripe listen --events ...` subscribe to exactly WEBHOOK_EVENTS:
 * test/node/stripe-events.test.ts checks that the docs say the same.
 */
export const CHECKOUT_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
] as const;

/**
 * Events that take access away again: a full refund (`charge.refunded` with `refunded: true`) and a dispute the
 * buyer won (`charge.dispute.closed` with status `lost`). Managed Payments sales send the same events: Stripe has
 * no Managed Payments-specific refund or dispute event.
 */
export const REVOCATION_EVENTS = ["charge.refunded", "charge.dispute.closed"] as const;

export const WEBHOOK_EVENTS = [...CHECKOUT_EVENTS, ...REVOCATION_EVENTS] as const;

export type CheckoutEventType = (typeof CHECKOUT_EVENTS)[number];
