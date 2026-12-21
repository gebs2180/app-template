/**
 * Part of the landing-page stack (WAITLIST_ENABLED): workers/handler.ts counts views only while it is on.
 * Cookieless page-view counts: one number per UTC day and traffic source. Nothing about the visitor is stored.
 * These are views, not unique visitors: a reload counts again.
 */
import { sql } from "drizzle-orm";
import { isbot } from "isbot";

import type { Database } from "../db/client.server";
import { pageView } from "../db/schema";
import { deleteOldPriceClickKeys } from "./price-click.server";
import { deleteOldAttempts } from "./rate-limit.server";
import { trafficSource, type TrafficSource } from "./traffic";

/** The source to count this request under, or null when it isn't a person viewing the home page. */
export function countedView(request: Request, response: Response): TrafficSource | null {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname !== "/" || response.status !== 200) return null;
  if (!(response.headers.get("content-type") ?? "").startsWith("text/html")) return null;
  const userAgent = request.headers.get("user-agent") ?? "";
  if (!userAgent || isbot(userAgent) || userAgent.startsWith("smoke-test/")) return null;
  const purpose = `${request.headers.get("sec-purpose") ?? ""} ${request.headers.get("purpose") ?? ""}`;
  if (/prefetch|prerender/i.test(purpose)) return null;
  // Signed-in visitors (the owner, or people who already have an account) aren't new demand.
  if ((request.headers.get("cookie") ?? "").includes("session_token=")) return null;
  return trafficSource(url.searchParams.get("utm_source"));
}

export async function recordPageView(db: Database, source: TrafficSource, now = new Date()): Promise<void> {
  await db
    .insert(pageView)
    .values({ day: now.toISOString().slice(0, 10), utmSource: source, views: 1 })
    .onConflictDoUpdate({ target: [pageView.day, pageView.utmSource], set: { views: sql`${pageView.views} + 1` } });
  // Visits also expire old form counters and yesterday's price-click visitor hashes, so they don't wait for the next
  // form submission or click.
  await deleteOldAttempts(db, now.getTime());
  await deleteOldPriceClickKeys(db, now);
}
