/**
 * Active days: the number of UTC days on which each user loaded a page signed in. It is the instrument for a first
 * version's pass mark, which is read from use. One row per user (`user_activity`): the count and the last day
 * counted, nothing about what they did. /admin shows only counts across users.
 *
 * Cheap by design: `getOptionalUser` calls `noteActiveDay` on every signed-in request. Each isolate remembers who it
 * has already counted today and skips them, so the write (one conditional upsert, after the response) happens about
 * once per user per day per isolate, and a repeat changes nothing.
 */
import { ne, sql } from "drizzle-orm";

import type { Database } from "../db/client.server";
import { userActivity } from "../db/schema";
import { log, serializeError } from "./log.server";

/** "YYYY-MM-DD" in UTC. */
export function utcDay(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Counts today for the user, once: the update runs only when the last day counted isn't today. */
export async function recordActiveDay(db: Database, userId: string, now = Date.now()): Promise<void> {
  const day = utcDay(now);
  await db
    .insert(userActivity)
    .values({ userId, activeDays: 1, lastActiveDay: day })
    .onConflictDoUpdate({
      target: userActivity.userId,
      set: { activeDays: sql`${userActivity.activeDays} + 1`, lastActiveDay: day },
      setWhere: ne(userActivity.lastActiveDay, day),
    });
}

/** Users this isolate has counted today. Reset when the day changes, so it never grows past a day's users. */
let countedDay = "";
const counted = new Set<string>();

/**
 * Records today for a signed-in user in the background, at most once per isolate per day. Never fails the request:
 * a lost count is logged.
 */
export function noteActiveDay(
  app: { db: Database; ctx: Pick<ExecutionContext, "waitUntil"> },
  userId: string,
  now = Date.now(),
): void {
  const day = utcDay(now);
  if (day !== countedDay) {
    countedDay = day;
    counted.clear();
  }
  if (counted.has(userId)) return;
  counted.add(userId);
  app.ctx.waitUntil(
    recordActiveDay(app.db, userId, now).catch((error: unknown) => {
      counted.delete(userId);
      log.warn("activity.record_failed", { error: serializeError(error) });
    }),
  );
}
