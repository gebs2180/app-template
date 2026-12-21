/**
 * The disclosed price click, part of the landing-page stack: plans with a monthly price and a "Choose plan" button
 * that counts interest at a price, then says plainly that nothing is for sale. Shared by the page and the server.
 * See docs/landing-page.md.
 */

export interface PriceClickPlan {
  /** From the name: lowercase letters, digits and dashes. Posted by the button. */
  id: string;
  name: string;
  /** US cents a month. */
  monthlyCents: number;
}

/**
 * The two phrases the dialog must say, word for word, so a test plan can quote them. NotForSaleMessage
 * (app/components/price-click.tsx) shows them; the tests hold both.
 */
export const NOT_FOR_SALE_PHRASES = ["nothing is for sale yet", "nothing was charged"] as const;

export const MAX_PLANS = 4;
export const MAX_PLAN_NAME = 40;
const PRICE = /^(\d{1,5})(?:\.(\d{1,2}))?$/;

/**
 * Reads PRICE_CLICK_PLANS: "Name:price" pairs, comma separated, the price in US dollars a month ("Solo:19,Crew:49.50").
 * An empty value means no plans. Errors name the problem, not the value.
 */
export function parsePriceClickPlans(raw: string): { plans: PriceClickPlan[] } | { error: string } {
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length > MAX_PLANS) return { error: `PRICE_CLICK_PLANS may list at most ${MAX_PLANS} plans` };
  const plans: PriceClickPlan[] = [];
  for (const entry of entries) {
    const colon = entry.lastIndexOf(":");
    const name = colon === -1 ? "" : entry.slice(0, colon).trim();
    const price = colon === -1 ? "" : entry.slice(colon + 1).trim();
    const match = PRICE.exec(price);
    if (!name || !match) {
      return { error: 'PRICE_CLICK_PLANS must be "Name:price" pairs in dollars a month, e.g. "Solo:19,Crew:49.50"' };
    }
    if (name.length > MAX_PLAN_NAME) {
      return { error: `PRICE_CLICK_PLANS: each plan name must be ${MAX_PLAN_NAME} characters or fewer` };
    }
    const monthlyCents = Number(match[1]) * 100 + Number((match[2] ?? "0").padEnd(2, "0"));
    if (monthlyCents === 0) return { error: "PRICE_CLICK_PLANS: every plan needs a price above zero" };
    const id = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    if (!id) return { error: "PRICE_CLICK_PLANS: each plan name needs a letter or digit" };
    if (plans.some((plan) => plan.id === id)) return { error: "PRICE_CLICK_PLANS: two plans have the same name" };
    plans.push({ id, name, monthlyCents });
  }
  return { plans };
}

/** "$19", "$49.50". */
export function formatMonthly(cents: number): string {
  const dollars = Math.floor(cents / 100);
  const rest = cents % 100;
  return rest === 0
    ? `$${dollars.toLocaleString("en-US")}`
    : `$${dollars.toLocaleString("en-US")}.${String(rest).padStart(2, "0")}`;
}
