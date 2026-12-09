/** Fixed-window rate limits for public forms, counted in D1 because Workers isolates share no memory. */
import { lt, sql } from "drizzle-orm";

import type { Database } from "../db/client.server";
import { formRateLimit } from "../db/schema";

/** Counters older than this are deleted. No window may be longer. */
const RETENTION_MS = 24 * 60 * 60 * 1000;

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

/** A keyed hash of the visitor's network, so the database never holds an IP address. */
export async function clientKey(request: Request, secret: string, purpose: string): Promise<string> {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(`${purpose}:${networkOf(ip)}`));
  return `${purpose}:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
