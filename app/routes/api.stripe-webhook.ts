/**
 * Stripe webhook endpoint: POST /api/stripe/webhook
 *
 * Register this URL in the Stripe dashboard (Developers > Webhooks) for the events in WEBHOOK_EVENTS
 * (app/lib/stripe-events.ts), or forward them locally with
 * `stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,charge.refunded,charge.dispute.closed --forward-to localhost:5173/api/stripe/webhook`.
 *
 * Responses: 400 for a missing or invalid signature (Stripe won't retry those), 200 once the event is recorded
 * (including duplicates and other apps' sessions, which are ignored), 500 if processing failed (Stripe retries with
 * backoff for up to 3 days).
 */
import { getApp } from "~/lib/app-context.server";
import { log, serializeError } from "~/lib/log.server";
import { processStripeEvent } from "~/lib/payments.server";
import { createStripe, verifyWebhookEvent, WebhookSignatureError } from "~/lib/stripe.server";

import type { Route } from "./+types/api.stripe-webhook";

/** Stripe events are well under this; it stops an unauthenticated caller from making us buffer huge bodies. */
const MAX_BODY_BYTES = 512 * 1024;

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * The body as text, or null once it passes `limit` bytes. Counts while reading, so a chunked body with no
 * Content-Length can't make the Worker buffer more than the limit.
 */
async function readBody(request: Request, limit: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function loader() {
  return json({ error: "Method not allowed" }, 405);
}

export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const { config, db } = getApp(context);
  if (!config.stripe) return json({ error: "Stripe is not configured" }, 503);

  const signature = request.headers.get("stripe-signature");
  if (!signature) return json({ error: "Missing Stripe-Signature header" }, 400);

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
  const payload = await readBody(request, MAX_BODY_BYTES);
  if (payload === null) return json({ error: "Payload too large" }, 413);

  let event;
  try {
    event = await verifyWebhookEvent(createStripe(config.stripe), payload, signature, config.stripe.webhookSecret);
  } catch (error) {
    if (error instanceof WebhookSignatureError) {
      log.warn("stripe.webhook.signature_invalid", { reason: error.message });
      return json({ error: "Invalid signature" }, 400);
    }
    throw error;
  }

  try {
    const result = await processStripeEvent(db, event, config.appUrl);
    return json({ received: true, duplicate: result.duplicate }, 200);
  } catch (error) {
    log.error("stripe.webhook.failed", { eventId: event.id, eventType: event.type, error: serializeError(error) });
    return json({ error: "Processing failed" }, 500);
  }
}
