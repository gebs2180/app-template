/** Active days and the owner's usage counts in /admin: counts only, never who or what. */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { eq, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { USER_OWNED_TABLES } from "~/db/owned.server";
import { note, user, userActivity } from "~/db/schema";
import { recordActiveDay, utcDay } from "~/lib/activity.server";
import { usageCounts } from "~/lib/usage.server";
import * as admin from "~/routes/admin";
import * as dashboard from "~/routes/dashboard";

import { createAppContext, createSignedInUser, get, routeArgs } from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

async function activityOf(userId: string) {
  const { app } = createAppContext();
  return app.db
    .select({ activeDays: userActivity.activeDays, lastActiveDay: userActivity.lastActiveDay })
    .from(userActivity)
    .where(eq(userActivity.userId, userId))
    .get();
}

describe("active days", () => {
  it("count each UTC day once, however many times the user comes back", async () => {
    const someone = await createSignedInUser("active-days@example.test");
    const { app } = createAppContext();
    const monday = Date.UTC(2026, 11, 14, 9);
    await recordActiveDay(app.db, someone.id, monday);
    await recordActiveDay(app.db, someone.id, monday + 3 * 60 * 60 * 1000);
    expect(await activityOf(someone.id)).toEqual({ activeDays: 1, lastActiveDay: "2026-12-14" });

    // Just before and after midnight UTC are two days.
    await recordActiveDay(app.db, someone.id, Date.UTC(2026, 11, 14, 23, 59));
    await recordActiveDay(app.db, someone.id, Date.UTC(2026, 11, 15, 0, 1));
    await recordActiveDay(app.db, someone.id, Date.UTC(2026, 11, 17, 12));
    expect(await activityOf(someone.id)).toEqual({ activeDays: 3, lastActiveDay: "2026-12-17" });
  });

  it("are recorded when a signed-in user loads a page, and not for anyone else", async () => {
    const visitor = await createSignedInUser("active-visitor@example.test");
    const bystander = await createSignedInUser("active-bystander@example.test");
    const ctx = createExecutionContext();
    const { context, app } = createAppContext();
    app.ctx = ctx;
    await dashboard.loader(routeArgs(get("/dashboard", visitor.cookie), context));
    await dashboard.loader(routeArgs(get("/dashboard", visitor.cookie), context));
    await waitOnExecutionContext(ctx);
    expect(await activityOf(visitor.id)).toEqual({ activeDays: 1, lastActiveDay: utcDay() });
    expect(await activityOf(bystander.id)).toBeUndefined();
  });

  it("go when the account goes", async () => {
    const leaving = await createSignedInUser("active-leaving@example.test");
    const { app } = createAppContext();
    await recordActiveDay(app.db, leaving.id);
    await app.db.delete(user).where(eq(user.id, leaving.id));
    expect(await activityOf(leaving.id)).toBeUndefined();
  });
});

describe("usage counts", () => {
  it("count accounts, active days and rows per table", async () => {
    const { app } = createAppContext();
    const now = Date.UTC(2026, 11, 20, 12);
    const before = await usageCounts(app.db, now);

    const [a, b, c] = await Promise.all(
      ["usage-a", "usage-b", "usage-c"].map((name) => createSignedInUser(`${name}@example.test`)),
    );
    if (!a || !b || !c) throw new Error("users not created");
    // a: active today and on 4 other days; b: once, 10 days ago; c: never.
    for (const daysAgo of [20, 15, 9, 3, 0]) await recordActiveDay(app.db, a.id, now - daysAgo * DAY_MS);
    await recordActiveDay(app.db, b.id, now - 10 * DAY_MS);
    await app.db.insert(note).values([
      { userId: a.id, body: "private one" },
      { userId: a.id, body: "private two" },
      { userId: b.id, body: "private three" },
    ]);

    const after = await usageCounts(app.db, now);
    expect(after.accounts - before.accounts).toBe(3);
    expect(after.confirmedAccounts - before.confirmedAccounts).toBe(3);
    expect(after.activeToday - before.activeToday).toBe(1);
    expect(after.activeLast7Days - before.activeLast7Days).toBe(1);
    expect(after.activeLast30Days - before.activeLast30Days).toBe(2);
    expect(after.totalActiveDays - before.totalActiveDays).toBe(6);
    const bucket = (counts: typeof after, label: string) =>
      counts.activeDays.find((row) => row.label === label)?.accounts ?? 0;
    expect(bucket(after, "0") - bucket(before, "0")).toBe(1);
    expect(bucket(after, "1") - bucket(before, "1")).toBe(1);
    expect(bucket(after, "5–9") - bucket(before, "5–9")).toBe(1);

    const notes = (counts: typeof after) => counts.tables.find((row) => row.table === "note");
    expect((notes(after)?.rows ?? 0) - (notes(before)?.rows ?? 0)).toBe(3);
    expect((notes(after)?.accounts ?? 0) - (notes(before)?.accounts ?? 0)).toBe(2);
    // Every user-owned table is counted.
    expect(after.tables.map((row) => row.table).sort()).toEqual(
      Object.values(USER_OWNED_TABLES)
        .map((table) => getTableName(table))
        .sort(),
    );
  });

  it("show in /admin with no emails, names or row content", async () => {
    // vitest.config.ts lists this address in ADMIN_EMAILS.
    const owner = await createSignedInUser("admin@example.test", "Owner Name");
    const someone = await createSignedInUser("usage-private@example.test", "Private Person");
    const { app, context } = createAppContext();
    await app.db.insert(note).values({ userId: someone.id, body: "a secret note body" });
    const page = await admin.loader(routeArgs(get("/admin", owner.cookie), context));
    const usage = JSON.stringify(page.usage);
    for (const secret of ["@", "Private Person", "Owner Name", "a secret note body", someone.id]) {
      expect(usage).not.toContain(secret);
    }
  });
});
