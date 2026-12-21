/**
 * POST /price-click: the landing page's "Choose plan" button (the disclosed price click). Public: anonymous visitors
 * are the point. 404 unless the waitlist is on and PRICE_CLICK_PLANS is set. A counted click, a repeat, a bot and a
 * flood all get the same answer, so scripts learn nothing; the page then shows the dialog that says nothing is for
 * sale. Nothing here can take a payment (test/node/price-click-guard.test.ts).
 */
import { data } from "react-router";

import { getApp } from "~/lib/app-context.server";
import { recordPriceClick } from "~/lib/price-click.server";

import type { Route } from "./+types/price-click";

export async function action({ request, context }: Route.ActionArgs) {
  const app = getApp(context);
  if (!app.config.priceClick) throw data(null, { status: 404 });
  // Other sites can't post clicks from their visitors' browsers.
  if (request.headers.get("Origin") !== app.config.appUrl) throw data(null, { status: 403 });
  const outcome = await recordPriceClick(app, request, await request.formData());
  if (outcome === "unknown-plan") throw data(null, { status: 400 });
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
