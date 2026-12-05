/**
 * The Stripe events the webhook acts on. Every other event type is acknowledged and ignored.
 *
 * The Stripe webhook endpoint (dashboard) and `stripe listen --events ...` subscribe to exactly this list:
 * test/node/stripe-events.test.ts checks that the docs say the same.
 */
export const CHECKOUT_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
] as const;

export type CheckoutEventType = (typeof CHECKOUT_EVENTS)[number];
