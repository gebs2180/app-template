/**
 * Counting "Choose plan" clicks (the disclosed price click, part of the landing-page stack). In order: honeypot, the
 * plan, people only (no bots, no signed-in visitors), a limit per network, a limit for everyone, then one count per
 * plan, visitor and UTC day. The caller answers the same whatever happens here, so scripts learn nothing.
 *
 * The visitor is a keyed hash of the day, the plan, the network address and the browser: no cookie, and no address,
 * browser string or email is stored. Two people on one network with the same browser count once; that undercounts,
 * which is the safe direction for a demand test. Hashes are deleted once their day is over.
 */
import { desc, lt, sql, sum } from "drizzle-orm";
import { isbot } from "isbot";

import type { Database } from "../db/client.server";
import { priceClick, priceClickVisitor } from "../db/schema";
import type { AppContext } from "./app-context.server";
import { formText } from "./forms";
import { log } from "./log.server";
import { clientKey, deleteOldAttempts, takeAttempt } from "./rate-limit.server";
import { HONEYPOT_FIELD } from "./waitlist";

const HOUR_MS = 60 * 60 * 1000;
/** Every try that gets past the honeypot counts, counted or not. A person clicks a few times at most. */
export const PRICE_CLICKS_PER_NETWORK_PER_HOUR = 20;
/** A ceiling on what a flood from many networks can add. Far above what a demand test expects. */
export const PRICE_CLICKS_TOTAL_PER_HOUR = 300;

export type PriceClickOutcome = "counted" | "repeat" | "ignored" | "unknown-plan";

const utcDay = (now: Date) => now.toISOString().slice(0, 10);

async function visitorKey(request: Request, secret: string, day: string, planId: string): Promise<string> {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const userAgent = request.headers.get("user-agent") ?? "";
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`price-click\n${day}\n${planId}\n${ip}\n${userAgent}`),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Counts one "Choose plan" click, at most once per plan, visitor and UTC day. Never throws for a visitor's input. */
export async function recordPriceClick(
  app: AppContext,
  request: Request,
  form: FormData,
  now = new Date(),
): Promise<PriceClickOutcome> {
  const { db, config } = app;
  if (formText(form, HONEYPOT_FIELD)) {
    log.info("price_click.honeypot");
    return "ignored";
  }
  const plan = config.priceClick?.plans.find((candidate) => candidate.id === formText(form, "plan"));
  if (!plan) return "unknown-plan";

  const userAgent = request.headers.get("user-agent") ?? "";
  if (!userAgent || isbot(userAgent)) return "ignored";
  // Signed-in visitors (the owner, or people who already have an account) aren't new demand: as for page views.
  if ((request.headers.get("cookie") ?? "").includes("session_token=")) return "ignored";

  await deleteOldAttempts(db, now.getTime());
  const networkKey = await clientKey(request, config.authSecret, "price-click");
  const windowed = { windowMs: HOUR_MS, now: now.getTime() };
  if (!(await takeAttempt(db, { key: networkKey, max: PRICE_CLICKS_PER_NETWORK_PER_HOUR, ...windowed }))) {
    log.warn("price_click.rate_limited", { scope: "network" });
    return "ignored";
  }
  if (!(await takeAttempt(db, { key: "price-click:all", max: PRICE_CLICKS_TOTAL_PER_HOUR, ...windowed }))) {
    log.warn("price_click.rate_limited", { scope: "all" });
    return "ignored";
  }

  const day = utcDay(now);
  await deleteOldPriceClickKeys(db, now);
  const key = await visitorKey(request, config.authSecret, day, `${plan.id}:${plan.monthlyCents}`);
  const [first] = await db
    .insert(priceClickVisitor)
    .values({ key, day })
    .onConflictDoNothing({ target: priceClickVisitor.key })
    .returning({ key: priceClickVisitor.key });
  if (!first) return "repeat";
  await db
    .insert(priceClick)
    .values({ day, plan: plan.name, monthlyCents: plan.monthlyCents, clicks: 1 })
    .onConflictDoUpdate({
      target: [priceClick.day, priceClick.plan, priceClick.monthlyCents],
      set: { clicks: sql`${priceClick.clicks} + 1` },
    });
  log.info("price_click.counted", { plan: plan.id });
  return "counted";
}

/** Deletes the visitor hashes of days that are over: only today's are needed to count once a day. */
export async function deleteOldPriceClickKeys(db: Database, now = new Date()): Promise<void> {
  await db.delete(priceClickVisitor).where(lt(priceClickVisitor.day, utcDay(now)));
}

/** Clicks by UTC day, plan and price, newest day first. For /admin and the tests. */
export function priceClickTotals(db: Database) {
  return db.select().from(priceClick).orderBy(desc(priceClick.day), priceClick.plan, priceClick.monthlyCents);
}

/** Clicks per plan and price over every day: the totals /admin shows, whatever the table above them holds. */
export async function priceClickPlanTotals(db: Database) {
  const rows = await db
    .select({ plan: priceClick.plan, monthlyCents: priceClick.monthlyCents, clicks: sum(priceClick.clicks) })
    .from(priceClick)
    .groupBy(priceClick.plan, priceClick.monthlyCents)
    .orderBy(priceClick.plan, priceClick.monthlyCents);
  return rows.map((row) => ({ ...row, clicks: Number(row.clicks ?? 0) }));
}
