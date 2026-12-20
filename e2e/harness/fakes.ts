/**
 * Local stand-ins for the three services the app calls, for the end-to-end run. The Worker's outbound stub
 * (./outbound.ts) sends each call here as `/<host><path>`:
 *
 * - Resend (`/api.resend.com/emails`): keeps every message so a test can read the confirmation link.
 * - Stripe (`/api.stripe.com/v1/checkout/sessions`): makes a Checkout Session; the fake Checkout page's "Pay"
 *   delivers a `checkout.session.completed` webhook to the app, signed with Stripe's own test-signature helper.
 * - Turnstile (`/challenges.cloudflare.com/turnstile/v0/siteverify`): passes Cloudflare's test secret and token.
 *
 * `/__e2e/...` paths are for the tests themselves. Listens on 127.0.0.1 only.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import Stripe from "stripe";

import { FAKES_PORT, STRIPE, TURNSTILE } from "./env.ts";

interface CapturedEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

interface CheckoutSession {
  id: string;
  amountTotal: number;
  currency: string;
  productName: string;
  clientReferenceId: string | null;
  customerEmail: string | null;
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
  paymentIntent: string;
}

const emails: CapturedEmail[] = [];
const sessions = new Map<string, CheckoutSession>();
const stripe = new Stripe(STRIPE.secretKey);

const token = () => randomBytes(12).toString("hex");

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": typeof body === "string" ? "text/html; charset=utf-8" : "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(text);
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const dollars = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);

/** Stripe's Checkout Session object, as far as the app reads it. */
function sessionObject(session: CheckoutSession, paid: boolean) {
  return {
    id: session.id,
    object: "checkout.session",
    mode: "payment",
    url: paid ? null : `https://checkout.stripe.com/c/pay/${session.id}`,
    amount_total: session.amountTotal,
    currency: session.currency,
    client_reference_id: session.clientReferenceId,
    customer_email: session.customerEmail,
    metadata: session.metadata,
    payment_intent: paid ? session.paymentIntent : null,
    payment_status: paid ? "paid" : "unpaid",
    status: paid ? "complete" : "open",
    livemode: false,
  };
}

function createSession(form: URLSearchParams): CheckoutSession {
  const metadata: Record<string, string> = {};
  for (const [key, value] of form) {
    const match = /^metadata\[(.+)\]$/.exec(key);
    if (match?.[1]) metadata[match[1]] = value;
  }
  const quantity = Number(form.get("line_items[0][quantity]") ?? "1");
  const unitAmount = Number(form.get("line_items[0][price_data][unit_amount]") ?? "0");
  const session: CheckoutSession = {
    id: `cs_test_e2e${token()}`,
    amountTotal: quantity * unitAmount,
    currency: form.get("line_items[0][price_data][currency]") ?? "usd",
    productName: form.get("line_items[0][price_data][product_data][name]") ?? "",
    clientReferenceId: form.get("client_reference_id"),
    customerEmail: form.get("customer_email"),
    metadata,
    successUrl: form.get("success_url") ?? "",
    cancelUrl: form.get("cancel_url") ?? "",
    paymentIntent: `pi_e2e${token()}`,
  };
  sessions.set(session.id, session);
  return session;
}

/**
 * Delivers `checkout.session.completed` to the app that made the session, as Stripe would. `badSignature` signs with
 * another secret, which the app must refuse. Returns the webhook's HTTP status.
 */
async function deliverCompleted(session: CheckoutSession, badSignature: boolean): Promise<number> {
  const payload = JSON.stringify({
    id: `evt_e2e${token()}`,
    object: "event",
    api_version: "2026-11-18.endive",
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    type: "checkout.session.completed",
    data: { object: sessionObject(session, true) },
  });
  const signature = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: badSignature ? ["whsec", "someOtherSecret"].join("_") : STRIPE.webhookSecret,
  });
  const appUrl = session.metadata.appUrl;
  if (!appUrl) throw new Error("The Checkout Session carries no metadata.appUrl");
  const response = await fetch(`${appUrl}/api/stripe/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": signature },
    body: payload,
  });
  return response.status;
}

/** The page the browser sees in place of Stripe's hosted Checkout. Plain links, so it needs no script. */
function checkoutPage(session: CheckoutSession, origin: string): string {
  const pay = `${origin}/__e2e/checkout/${session.id}/pay`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Fake Checkout</title>
    <meta name="viewport" content="width=device-width">
    <meta name="e2e-static" content="true">
  </head>
  <body>
    <main>
      <h1>Fake Checkout (end-to-end run)</h1>
      <p>${escapeHtml(session.productName)}</p>
      <p>Total: ${escapeHtml(dollars(session.amountTotal, session.currency))}</p>
      <p><a href="${escapeHtml(pay)}">Pay</a></p>
      <p><a href="${escapeHtml(session.cancelUrl)}">Cancel</a></p>
    </main>
  </body>
</html>`;
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${FAKES_PORT}`);
  const route = `${request.method} ${url.pathname}`;

  if (route === "GET /__e2e/health") return send(response, 200, { status: "ok" });

  // ---- Resend
  if (route === "POST /api.resend.com/emails") {
    const message = JSON.parse(await readBody(request)) as {
      to: string[];
      subject: string;
      text: string;
      html: string;
    };
    for (const to of message.to) emails.push({ to, subject: message.subject, text: message.text, html: message.html });
    return send(response, 200, { id: `email_e2e${token()}` });
  }
  if (route === "GET /__e2e/emails") {
    const to = (url.searchParams.get("to") ?? "").toLowerCase();
    return send(
      response,
      200,
      emails.filter((message) => message.to.toLowerCase() === to),
    );
  }

  // ---- Turnstile
  if (route === "POST /challenges.cloudflare.com/turnstile/v0/siteverify") {
    const form = new URLSearchParams(await readBody(request));
    const success = form.get("secret") === TURNSTILE.secretKey && form.get("response") === TURNSTILE.token;
    return send(response, 200, success ? { success } : { success, "error-codes": ["invalid-input-response"] });
  }

  // ---- Stripe
  if (route === "POST /api.stripe.com/v1/checkout/sessions") {
    if (request.headers.authorization !== `Bearer ${STRIPE.secretKey}`) {
      return send(response, 401, { error: { type: "invalid_request_error", message: "Invalid API key." } });
    }
    const session = createSession(new URLSearchParams(await readBody(request)));
    return send(response, 200, sessionObject(session, false), { "Request-Id": `req_e2e${token()}` });
  }
  const checkout = /^\/__e2e\/checkout\/(cs_test_[A-Za-z0-9]+)(\/pay)?$/.exec(url.pathname);
  if (request.method === "GET" && checkout?.[1]) {
    const session = sessions.get(checkout[1]);
    if (!session) return send(response, 404, { error: "Unknown Checkout Session" });
    if (!checkout[2]) return send(response, 200, checkoutPage(session, url.origin));
    // "Pay": the webhook first, then back to the app's success page, like Stripe's redirect.
    const status = await deliverCompleted(session, url.searchParams.get("signature") === "bad");
    return send(response, 303, "", {
      Location: session.successUrl.replace("{CHECKOUT_SESSION_ID}", session.id),
      "X-Webhook-Status": String(status),
    });
  }

  send(response, 404, { error: `The fake has no answer for ${route}` });
}

export function startFakes(): Promise<void> {
  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      console.error("fakes: request failed", error);
      if (!response.headersSent) send(response, 500, { error: "The fake failed; see its log." });
    });
  });
  return new Promise((resolveListening) => {
    server.listen(FAKES_PORT, "127.0.0.1", () => {
      console.log(`fakes: listening on http://127.0.0.1:${FAKES_PORT}`);
      resolveListening();
    });
  });
}
