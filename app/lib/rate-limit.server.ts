/** Fixed-window rate limits for public forms and account emails, counted in D1 because Workers isolates share no memory. */
import { and, eq, gt, lt, sql } from "drizzle-orm";

import type { Database } from "../db/client.server";
import { formRateLimit } from "../db/schema";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Counters older than this are deleted. No window may be longer. */
const RETENTION_MS = DAY_MS;

/** Account emails of one kind (confirmation, password reset, welcome) to one address. */
const EMAILS_PER_HOUR = 3;
const EMAILS_PER_DAY = 6;

interface EmailTurn {
  secret: string;
  kind: string;
  address: string;
}

/** Counts one attempt against `key` and says whether it is within `max` per window. */
export async function takeAttempt(
  db: Database,
  { key, max, windowMs, now = Date.now() }: { key: string; max: number; windowMs: number; now?: number },
): Promise<boolean> {
  const expired = sql`${formRateLimit.windowStart} <= ${now - windowMs}`;
  const [row] = await db
    .insert(formRateLimit)
    .values({ key, count: 1, windowStart: new Date(now) })
    // One statement, so parallel requests can't both read the old count.
    .onConflictDoUpdate({
      target: formRateLimit.key,
      set: {
        count: sql`case when ${expired} then 1 else ${formRateLimit.count} + 1 end`,
        windowStart: sql`case when ${expired} then ${now} else ${formRateLimit.windowStart} end`,
      },
    })
    .returning({ count: formRateLimit.count });
  return (row?.count ?? max + 1) <= max;
}

export async function deleteOldAttempts(db: Database, now = Date.now()): Promise<void> {
  await db.delete(formRateLimit).where(lt(formRateLimit.windowStart, new Date(now - RETENTION_MS)));
}

/** An IPv6 customer usually holds a whole /64, so that is what gets limited. */
export function networkOf(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(gap).fill("0"), ...right];
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
}

/** `value` as a keyed hash, so the database holds no network or email address. */
async function hashedKey(secret: string, purpose: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(`${purpose}:${value}`));
  return `${purpose}:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** The key to count a visitor's network under. */
export function clientKey(request: Request, secret: string, purpose: string): Promise<string> {
  return hashedKey(secret, purpose, networkOf(request.headers.get("cf-connecting-ip") ?? "unknown"));
}

function emailKey({ secret, kind, address }: EmailTurn): Promise<string> {
  return hashedKey(secret, `email-${kind}`, address.trim().toLowerCase());
}

/**
 * Whether one more account email of this kind may go to the address now, counting it if so. The hour comes first, so
 * an email it holds back doesn't use up the day. The links in emails already sent keep working for their hour.
 */
export async function takeEmailTurn(
  db: Database,
  { now = Date.now(), ...turn }: EmailTurn & { now?: number },
): Promise<boolean> {
  // Here too, because an app without the waitlist has no form or counted visit that clears old counters.
  await deleteOldAttempts(db, now);
  const key = await emailKey(turn);
  return (
    (await takeAttempt(db, { key: `${key}:hour`, max: EMAILS_PER_HOUR, windowMs: HOUR_MS, now })) &&
    (await takeAttempt(db, { key: `${key}:day`, max: EMAILS_PER_DAY, windowMs: DAY_MS, now }))
  );
}

/** Gives back a turn whose email failed to send, so the person can ask again once mail works. */
export async function returnEmailTurn(db: Database, turn: EmailTurn): Promise<void> {
  const key = await emailKey(turn);
  // Refused attempts are counted past the limit, so go to one below it rather than one below the count.
  const giveBack = (max: number) => ({
    count: sql`case when ${formRateLimit.count} > ${max} then ${max - 1} else ${formRateLimit.count} - 1 end`,
  });
  const at = (window: "hour" | "day") => and(eq(formRateLimit.key, `${key}:${window}`), gt(formRateLimit.count, 0));
  await db.batch([
    db.update(formRateLimit).set(giveBack(EMAILS_PER_HOUR)).where(at("hour")),
    db.update(formRateLimit).set(giveBack(EMAILS_PER_DAY)).where(at("day")),
  ]);
}
