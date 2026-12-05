import { useEffect } from "react";
import { useRevalidator } from "react-router";

import { AuthLayout } from "~/components/auth-layout";
import { TextLink } from "~/components/text-link";
import { getApp } from "~/lib/app-context.server";
import { requireUser } from "~/lib/auth.server";
import { findPurchaseForUser } from "~/lib/payments.server";
import { formatPrice } from "~/lib/products";
import { site } from "~/lib/site";

import type { Route } from "./+types/checkout-success";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Payment · ${site.name}` }];
}

/**
 * Stripe redirects here after payment. The page only reads the purchase row: the webhook is what marks it paid,
 * so a forged ?session_id= can't grant anything (and only the signed-in user's own purchases are found).
 */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { user } = await requireUser(request, context);
  const sessionId = new URL(request.url).searchParams.get("session_id") ?? "";
  const purchase = sessionId ? await findPurchaseForUser(getApp(context).db, user.id, sessionId) : undefined;
  return { purchase: purchase ?? null };
}

const POLL_INTERVAL_MS = 2_000;
const MAX_POLLS = 15;

export default function CheckoutSuccess({ loaderData }: Route.ComponentProps) {
  const { purchase } = loaderData;
  const revalidator = useRevalidator();
  const pending = purchase?.status === "pending";

  // The webhook usually lands within seconds; re-check a few times while the payment is processing.
  useEffect(() => {
    if (!pending) return;
    let polls = 0;
    const timer = setInterval(() => {
      polls += 1;
      if (polls > MAX_POLLS) clearInterval(timer);
      else void revalidator.revalidate();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the revalidator identity changes on every render
  }, [pending]);

  if (!purchase) {
    return (
      <AuthLayout title="We couldn't find that payment">
        <p>
          If you completed a payment, it will show on your <TextLink to="/dashboard">dashboard</TextLink> shortly.
        </p>
      </AuthLayout>
    );
  }

  const amount =
    purchase.amountTotal !== null && purchase.currency ? formatPrice(purchase.amountTotal, purchase.currency) : null;
  return (
    <AuthLayout
      title={
        purchase.status === "paid"
          ? "Thanks, payment received"
          : purchase.status === "pending"
            ? "Payment processing"
            : "Payment status"
      }
    >
      <div className="flex flex-col gap-4" role="status" aria-live="polite">
        {purchase.status === "paid" ? (
          <p>{amount ? `We received your payment of ${amount}.` : "We received your payment."}</p>
        ) : purchase.status === "pending" ? (
          <p>Stripe is confirming your payment. This page updates by itself.</p>
        ) : purchase.status === "refunded" ? (
          <p>This payment was refunded.</p>
        ) : purchase.status === "charged_back" ? (
          <p>This payment was reversed by your bank.</p>
        ) : (
          <p>This payment didn&apos;t go through ({purchase.status}). You weren&apos;t charged.</p>
        )}
        <p>
          <TextLink to="/dashboard">Back to your dashboard</TextLink>
        </p>
      </div>
    </AuthLayout>
  );
}
