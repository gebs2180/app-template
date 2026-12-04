/**
 * Stripe client and webhook verification for Workers.
 *
 * stripe-node resolves its worker build under workerd (fetch for HTTP, Web Crypto for signatures). Signature
 * checks must use the async API: Web Crypto has no synchronous HMAC.
 */
import Stripe from "stripe";

import type { StripeConfig } from "./config.server";

/** Pinned so Stripe's account-level default can't change response shapes under us. Bump it with the SDK. */
export const STRIPE_API_VERSION = "2026-11-18.endive";

const cryptoProvider = Stripe.createSubtleCryptoProvider();

export function createStripe(config: StripeConfig): Stripe {
  return new Stripe(config.secretKey, {
    apiVersion: STRIPE_API_VERSION,
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
    timeout: 15_000,
  });
}

export class WebhookSignatureError extends Error {
  override name = "WebhookSignatureError";
}

/**
 * Verifies the Stripe-Signature header against the raw request body and returns the parsed event.
 * `payload` must be the body exactly as received (`await request.text()`), not re-serialized JSON.
 */
export async function verifyWebhookEvent(
  stripe: Stripe,
  payload: string,
  signature: string,
  webhookSecret: string,
): Promise<Stripe.Event> {
  try {
    return await stripe.webhooks.constructEventAsync(payload, signature, webhookSecret, undefined, cryptoProvider);
  } catch (error) {
    throw new WebhookSignatureError(error instanceof Error ? error.message : "Invalid signature");
  }
}
