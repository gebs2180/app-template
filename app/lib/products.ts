/**
 * The product catalog. Checkout builds the Stripe price from these values (`price_data`), so no products or prices
 * need to exist in the Stripe dashboard. Prices are in the currency's smallest unit (cents).
 */
export interface Product {
  id: string;
  name: string;
  description: string;
  unitAmount: number;
  currency: "usd";
  /**
   * Stripe product tax code (https://docs.stripe.com/tax/tax-codes). Required: Checkout fails without one when
   * Stripe Tax or Managed Payments is on, so every product carries one whether or not those are on today.
   */
  taxCode: `txcd_${string}`;
}

export const EXAMPLE_PRODUCT: Product = {
  id: "example-product",
  name: "Example product",
  description: "A one-off test purchase that shows the checkout and webhook flow end to end.",
  unitAmount: 500,
  currency: "usd",
  // "Software as a service (SaaS) - personal use": cloud software the buyer doesn't download, for personal use.
  taxCode: "txcd_10103000",
};

export const PRODUCTS: readonly Product[] = [EXAMPLE_PRODUCT];

export function findProduct(id: string): Product | undefined {
  return PRODUCTS.find((product) => product.id === id);
}

export function formatPrice(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(amount / 100);
}
