/** The owner's usage counts for /admin (requireAdmin guards the page): counts across all users, nothing else. */
import { count, countDistinct, eq, getTableName, gte } from "drizzle-orm";

import type { Database } from "../db/client.server";
import { USER_OWNED_TABLES, type OwnedTable } from "../db/owned.server";
import { user, userActivity } from "../db/schema";
import { utcDay } from "./activity.server";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Accounts by how many days they've been active. "0" is an account that never loaded a page signed in. */
export const ACTIVE_DAY_BUCKETS = [
  { label: "0", min: 0, max: 0 },
  { label: "1", min: 1, max: 1 },
  { label: "2–4", min: 2, max: 4 },
  { label: "5–9", min: 5, max: 9 },
  { label: "10+", min: 10, max: Number.POSITIVE_INFINITY },
] as const;

/**
 * The owner's view of use, for a first version's pass mark: counts across all users and nothing else. No emails, no
 * names, no row content, and nothing per user.
 */
export async function usageCounts(db: Database, now = Date.now()) {
  const sinceDay = (days: number) => utcDay(now - (days - 1) * DAY_MS);
  const activeSince = (days: number) =>
    db
      .select({ total: count() })
      .from(userActivity)
      .where(gte(userActivity.lastActiveDay, sinceDay(days)))
      .get();

  const [accounts, confirmed, today, week, month, byDays, tables] = await Promise.all([
    db.select({ total: count() }).from(user).get(),
    db.select({ total: count() }).from(user).where(eq(user.emailVerified, true)).get(),
    activeSince(1),
    activeSince(7),
    activeSince(30),
    db
      .select({ activeDays: userActivity.activeDays, accounts: count() })
      .from(userActivity)
      .groupBy(userActivity.activeDays),
    Promise.all(
      Object.values(USER_OWNED_TABLES).map(async (table: OwnedTable) => {
        const row = await db
          .select({ rows: count(), owners: countDistinct(table.userId) })
          .from(table)
          .get();
        return { table: getTableName(table), rows: row?.rows ?? 0, accounts: row?.owners ?? 0 };
      }),
    ),
  ]);

  const total = accounts?.total ?? 0;
  const withActivity = byDays.reduce((sum, row) => sum + row.accounts, 0);
  const activeDays = ACTIVE_DAY_BUCKETS.map(({ label, min, max }) => ({
    label,
    accounts:
      min === 0
        ? Math.max(0, total - withActivity)
        : byDays
            .filter((row) => row.activeDays >= min && row.activeDays <= max)
            .reduce((s, row) => s + row.accounts, 0),
  }));

  return {
    accounts: total,
    confirmedAccounts: confirmed?.total ?? 0,
    activeToday: today?.total ?? 0,
    activeLast7Days: week?.total ?? 0,
    activeLast30Days: month?.total ?? 0,
    totalActiveDays: byDays.reduce((sum, row) => sum + row.activeDays * row.accounts, 0),
    activeDays,
    tables,
  };
}
