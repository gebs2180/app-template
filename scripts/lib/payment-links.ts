/**
 * The price click's promise, as a check: while "Choose plan" is on a page, nothing there can take a payment. Used by
 * test/node/price-click-guard.test.ts (wrangler.jsonc and the landing page's source, on every CI run), by
 * test/workers/price-click.test.tsx (the rendered page) and by scripts/smoke.ts (the deployed page).
 */

const PATTERNS = [
  // Stripe's hosted payment pages, Payment Links, the customer portal and Stripe.js.
  /https?:\/\/(?:buy|checkout|billing|pay|js)\.stripe\.com[^\s"'<>)]*/gi,
  /https?:\/\/(?:www\.)?(?:paypal\.com|paypal\.me)[^\s"'<>)]*/gi,
  // A link or form that leads to the app's own checkout, and the dashboard's checkout button.
  /(?:href|action)=["'][^"']*checkout[^"']*["']/gi,
  /value=["']checkout["']/gi,
];

/** Every payment link or checkout form found in a page or a source file, in the order found. */
export function paymentLinksIn(text: string): string[] {
  // Patterns in order, earlier ones winning where two overlap: a checkout.stripe.com link inside href="..." is
  // reported once, as the URL.
  const kept: { index: number; match: string }[] = [];
  for (const pattern of PATTERNS) {
    for (const { index, 0: match } of text.matchAll(pattern)) {
      const overlaps = kept.some(
        (other) => index < other.index + other.match.length && other.index < index + match.length,
      );
      if (!overlaps) kept.push({ index, match });
    }
  }
  return kept.sort((a, b) => a.index - b.index).map(({ match }) => match);
}

/** A Wrangler environment's vars that put "Choose plan" beside checkout. Mirrors parseConfig's refusal. */
export function priceClickConfigProblems(envName: string, vars: Record<string, unknown>): string[] {
  const plans = typeof vars.PRICE_CLICK_PLANS === "string" ? vars.PRICE_CLICK_PLANS.trim() : "";
  if (!plans || vars.WAITLIST_ENABLED === "false") return [];
  return vars.CHECKOUT_ENABLED === "false"
    ? []
    : [`${envName}: PRICE_CLICK_PLANS is set while CHECKOUT_ENABLED is "true"`];
}
