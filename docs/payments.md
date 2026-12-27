# Payments

How Stripe Checkout and its webhook work.
The rules that always apply are in [AGENTS.md](../AGENTS.md). If this file contradicts it, AGENTS.md wins: report it.

## How it works

- Products live in `app/lib/products.ts` (prices in cents). Checkout: `createCheckoutSession` in
  `app/lib/payments.server.ts`; the success page only reads the purchase, the webhook marks it paid.
- Every product needs a Stripe product tax code (`taxCode`, from https://docs.stripe.com/tax/tax-codes), sent as
  `product_data.tax_code`. With Managed Payments or Stripe Tax on, Checkout fails without one ("product tax code
  is missing"); with one, checkouts work whether or not they are on. Use `TAX_CODES.saasPersonal`
  (`txcd_10103000`, the example's) or `TAX_CODES.saasBusiness` (`txcd_10103001`, software bought for work), or
  another code that fits what the app sells. A product without one fails typecheck.
- Managed Payments (Stripe as merchant of record) is set explicitly on every Checkout Session
  (`managed_payments[enabled]`), on by default; a product sets `managedPayments: false` to opt out. Only digital,
  fully automated products qualify. With it on, Checkout refuses `automatic_tax`, `tax_id_collection`,
  `payment_method_types`, shipping and statement-descriptor options: don't add them.
- Checkout Sessions carry `metadata.appUrl`; the webhook ignores sessions whose `appUrl` isn't this app's
  `APP_URL`, because every app and environment on the Stripe account receives every event.
- The webhook verifies the signature on the raw body (`constructEventAsync`), records the event id in
  `stripe_event` in the same D1 batch as its effects, and ignores redeliveries. Effects are idempotent upserts that
  never downgrade a paid purchase. Put emails or API calls triggered by an event on a Queue keyed on the event id.
- Refunds revoke: a full refund (`charge.refunded`) moves the purchase to `refunded`, a lost dispute
  (`charge.dispute.closed`) to `charged_back`; both are final. They find the purchase by PaymentIntent and are
  recorded in `payment_revocation` first, so one that arrives before `checkout.session.completed` still applies.
  Partial refunds keep access. Gate what a purchase unlocks on `hasPaidPurchase` (status `paid` only).
- Local webhooks: Zach runs the `stripe listen` command in [AGENTS.md](../AGENTS.md), "Payments",
  and pastes the printed `whsec_...` into `.dev.vars` as `STRIPE_WEBHOOK_SECRET`, with a test key
  (`sk_test_`/`rk_test_`) as `STRIPE_SECRET_KEY`. The Stripe CLI requires `--events`: the list is `WEBHOOK_EVENTS`
  in `app/lib/stripe-events.ts`, and `test/node/stripe-events.test.ts` keeps that command in step with it.
  Test card: 4242 4242 4242 4242, any future date, any CVC.
