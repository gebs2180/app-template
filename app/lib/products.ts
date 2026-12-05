/**
 * The product catalog. Checkout builds the Stripe price from these values (`price_data`), so no products or prices
 * need to exist in the Stripe dashboard. Prices are in the currency's smallest unit (cents).
 */

/**
 * Stripe product tax codes the lab's apps use (https://docs.stripe.com/tax/tax-codes). Both are eligible for
 * Managed Payments. Pick by who buys: personal for consumers, business for software bought for work.
 */
export const TAX_CODES = {
  /** "Software as a service (SaaS) - personal use": cloud software the buyer doesn't download, for personal use. */
  saasPersonal: "txcd_10103000",
  /** "Software as a service (SaaS) - business use": the same, bought by a business for business use. */
  saasBusiness: "txcd_10103001",
} as const satisfies Record<string, `txcd_${string}`>;

export interface Product {
  id: string;
  name: string;
  description: string;
  unitAmount: number;
  currency: "usd";
  /**
   * Stripe product tax code: `TAX_CODES.saasPersonal`, `TAX_CODES.saasBusiness` or another code from Stripe's
   * list. Required: Checkout fails without one when Stripe Tax or Managed Payments is on, so every product carries
   * one whether or not those are on today.
   */
  taxCode: `txcd_${string}`;
  /**
   * Sell through Stripe Managed Payments (Stripe, as Link, is the merchant of record and handles sales tax). On
   * unless set to `false`. Only digital, fully automated products with an eligible tax code qualify
   * (https://docs.stripe.com/payments/managed-payments/eligibility): turn it off for anything else, and decide how
   * that product's tax is handled first.
   */
  managedPayments?: boolean;
}

export const EXAMPLE_PRODUCT: Product = {
  id: "example-product",
  name: "Example product",
  description: "A one-off test purchase that shows the checkout and webhook flow end to end.",
  unitAmount: 500,
  currency: "usd",
  taxCode: TAX_CODES.saasPersonal,
};

export const PRODUCTS: readonly Product[] = [EXAMPLE_PRODUCT];

export function findProduct(id: string): Product | undefined {
  return PRODUCTS.find((product) => product.id === id);
}

/** Whether Checkout sells this product through Managed Payments: on by default. */
export function usesManagedPayments(product: Product): boolean {
  return product.managedPayments ?? true;
}

export function formatPrice(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(amount / 100);
}
