/**
 * Each user sees and changes only their own rows. Table-driven over every user-owned table, the way
 * auth-guards.test.ts is over every route:
 *
 * - A table that references `user.id` must be listed in USER_OWNED_TABLES (app/db/owned.server.ts) and in TABLES
 *   below, or this test fails. Better Auth's own tables are the only exceptions (AUTH_TABLES).
 * - Through `ownedBy`, user B can't read, update or delete user A's rows, and can't plant or move rows into A's
 *   account.
 * - Through the routes, B can't see or change A's rows (each table's `routes` check), and A's rows are in A's
 *   account export, not B's.
 * - No route queries a user-owned table with `db` directly: routes go through `ownedBy`.
 *
 * Adding a user-owned table: add it to USER_OWNED_TABLES, then give it an entry here with a sample row, a change
 * and a check through the routes that use it.
 */
import { eq, getTableName, is, sql } from "drizzle-orm";
import { getTableConfig, type SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { ownedBy, USER_OWNED_TABLES, type OwnedTable, type UserOwnedTableName } from "~/db/owned.server";
import * as schema from "~/db/schema";
import { utcDay } from "~/lib/activity.server";
import { user } from "~/db/schema";
import * as exportCsv from "~/routes/account.export-csv";
import * as checkoutSuccess from "~/routes/checkout-success";
import * as dashboard from "~/routes/dashboard";

import { createAppContext, createSignedInUser, get, post, routeArgs } from "./helpers";

type SignedIn = Awaited<ReturnType<typeof createSignedInUser>>;

interface TableCase<T extends OwnedTable> {
  /** A row for the user, with a fresh `id` each call; the test inserts it with `db` directly. */
  row: (userId: string) => T["$inferInsert"] & { id: string };
  /** A change to make with `update`: B's attempt must leave A's row as it was. */
  change: Partial<Omit<T["$inferInsert"], "userId">>;
  /** B goes through every route that reads or writes the table, aiming at A's row; A's row must be untouched. */
  routes: (args: { alice: SignedIn; bob: SignedIn; rowId: string }) => Promise<void>;
}

/**
 * Server modules that read or write user-owned tables for the system rather than for the signed-in user, so they
 * use `db` directly. Everything else in app/routes and app/lib goes through `ownedBy`.
 */
const SYSTEM_MODULES = new Set([
  // The Stripe webhook writes purchases (its user-facing reads use ownedBy).
  "/app/lib/payments.server.ts",
  // Counts the signed-in user's active day, keyed on the session's user id, never on input.
  "/app/lib/activity.server.ts",
  // Owner-only counts across all users: no row content, no ids from the request.
  "/app/lib/usage.server.ts",
]);

/** Tables that reference `user.id` but belong to Better Auth, which scopes them itself. */
const AUTH_TABLES = new Set(["session", "account"]);

const TABLES: { [K in UserOwnedTableName]: TableCase<(typeof USER_OWNED_TABLES)[K]> } = {
  note: {
    row: (userId) => ({ id: crypto.randomUUID(), userId, body: "Alice's private note" }),
    change: { body: "changed" },
    async routes({ alice, bob, rowId }) {
      const bobView = await dashboard.loader(routeArgs(get("/dashboard", bob.cookie), createAppContext().context));
      expect(bobView.notes.map(({ id }) => id)).not.toContain(rowId);
      const aliceView = await dashboard.loader(routeArgs(get("/dashboard", alice.cookie), createAppContext().context));
      expect(aliceView.notes.map(({ id }) => id)).toContain(rowId);

      await dashboard.action(
        routeArgs(post("/dashboard", { intent: "delete-note", id: rowId }, bob.cookie), createAppContext().context),
      );
    },
  },
  purchase: {
    row: (userId) => ({
      id: `cs_test_${crypto.randomUUID()}`,
      userId,
      productId: "example",
      amountTotal: 500,
      currency: "usd",
      status: "pending",
    }),
    change: { status: "paid" },
    async routes({ alice, bob, rowId }) {
      const bobView = await dashboard.loader(routeArgs(get("/dashboard", bob.cookie), createAppContext().context));
      expect(bobView.purchases.map(({ id }) => id)).not.toContain(rowId);
      const aliceView = await dashboard.loader(routeArgs(get("/dashboard", alice.cookie), createAppContext().context));
      expect(aliceView.purchases.map(({ id }) => id)).toContain(rowId);

      const path = `/checkout/success?session_id=${rowId}`;
      const bobSuccess = await checkoutSuccess.loader(routeArgs(get(path, bob.cookie), createAppContext().context));
      expect(bobSuccess.purchase).toBeNull();
      const aliceSuccess = await checkoutSuccess.loader(routeArgs(get(path, alice.cookie), createAppContext().context));
      expect(aliceSuccess.purchase?.id).toBe(rowId);
    },
  },
  userActivity: {
    // Today, so the active-day count that B's and A's page loads record leaves A's row as it is.
    row: (userId) => ({ id: crypto.randomUUID(), userId, activeDays: 3, lastActiveDay: utcDay() }),
    change: { activeDays: 9 },
    async routes({ bob }) {
      // No page shows or changes it; B's own page loads count only B's day. The export check below covers reads.
      const ctx = createExecutionContext();
      const { context, app } = createAppContext();
      app.ctx = ctx;
      await dashboard.loader(routeArgs(get("/dashboard", bob.cookie), context));
      await waitOnExecutionContext(ctx);
    },
  },
};

const schemaTables = Object.entries(schema as Record<string, unknown>).filter((entry): entry is [string, SQLiteTable] =>
  is(entry[1], SQLiteTable),
);
const referencesUser = (table: SQLiteTable) =>
  getTableConfig(table).foreignKeys.some((key) => key.reference().foreignTable === user);

const cases = (Object.keys(TABLES) as UserOwnedTableName[]).map((name) => ({
  name,
  table: USER_OWNED_TABLES[name] as OwnedTable,
  spec: TABLES[name],
}));

let userCount = 0;
const newUser = () => createSignedInUser(`isolation-${++userCount}-${crypto.randomUUID()}@example.test`);

/** `<table>.id = <rowId>`: every user-owned table has an `id` primary key. */
const byId = (table: OwnedTable, rowId: string) => eq((table as unknown as { id: SQLiteColumn }).id, rowId);

async function readRow(table: OwnedTable, rowId: string) {
  const { app } = createAppContext();
  return app.db.select().from(table).where(byId(table, rowId)).get();
}

async function insertRow(table: OwnedTable, row: Record<string, unknown>) {
  const { app } = createAppContext();
  await app.db.insert(table).values(row as never);
}

describe("data isolation", () => {
  it("knows every user-owned table", () => {
    const owned = schemaTables
      .filter(([, table]) => referencesUser(table) && !AUTH_TABLES.has(getTableName(table)))
      .map(([name]) => name)
      .sort();
    expect(Object.keys(USER_OWNED_TABLES).sort()).toEqual(owned);
    expect(Object.keys(TABLES).sort()).toEqual(owned);
    for (const [name, table] of Object.entries(USER_OWNED_TABLES)) {
      expect("id" in table, `${name} needs an id primary key (AGENTS.md, "How to add a database table")`).toBe(true);
    }
    for (const name of AUTH_TABLES) {
      expect(schemaTables.some(([, table]) => getTableName(table) === name)).toBe(true);
    }
    for (const [name, table] of Object.entries(USER_OWNED_TABLES)) {
      expect((schema as Record<string, unknown>)[name]).toBe(table);
    }
  });

  it("no route or server module queries a user-owned table with db directly", () => {
    const sources = {
      ...import.meta.glob<string>("/app/routes/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }),
      ...import.meta.glob<string>("/app/lib/*.server.ts", { query: "?raw", import: "default", eager: true }),
    };
    expect(Object.keys(sources).length).toBeGreaterThan(10);
    const offenders: string[] = [];
    for (const [file, source] of Object.entries(sources)) {
      if (SYSTEM_MODULES.has(file)) continue;
      for (const name of Object.keys(USER_OWNED_TABLES)) {
        const direct = new RegExp(
          String.raw`\.from\(\s*${name}\b|Join\(\s*${name}\b|\bdb\s*\.\s*(insert|update|delete)\(\s*${name}\b|\bquery\s*\.\s*${name}\b`,
        );
        if (direct.test(source)) offenders.push(`${file}: ${name}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("refuses an empty user id, an empty insert and an empty update", () => {
    const { app } = createAppContext();
    expect(() => ownedBy(app.db, "")).toThrow();
    expect(() => ownedBy(app.db, "someone").insert(USER_OWNED_TABLES.note, [])).toThrow();
    expect(() => ownedBy(app.db, "someone").update(USER_OWNED_TABLES.note, { userId: "x" } as never)).toThrow();
  });

  describe.each(cases)("$name", ({ table, spec }) => {
    it("B can't read A's rows through ownedBy", async () => {
      const [alice, bob] = [await newUser(), await newUser()];
      const row = spec.row(alice.id);
      await insertRow(table, row);
      const { app } = createAppContext();

      const bobRows = await ownedBy(app.db, bob.id).select(table, { userId: table.userId });
      expect(bobRows).toEqual([]);
      const aliceRows = await ownedBy(app.db, alice.id).select(table, { userId: table.userId });
      expect(aliceRows).toEqual([{ userId: alice.id }]);
    });

    it("B can't update or delete A's rows through ownedBy", async () => {
      const [alice, bob] = [await newUser(), await newUser()];
      const row = spec.row(alice.id);
      const rowId = row.id;
      await insertRow(table, row);
      const before = await readRow(table, rowId);
      const { app } = createAppContext();
      const bobs = ownedBy(app.db, bob.id);

      await bobs.update(table, spec.change);
      await bobs.delete(table);
      expect(await readRow(table, rowId)).toEqual(before);

      // The scope holds when the condition names A's row outright.
      await bobs.update(table, spec.change, byId(table, rowId));
      await bobs.delete(table, byId(table, rowId));
      expect(await readRow(table, rowId)).toEqual(before);

      // A can change and delete their own row, so the checks above aren't vacuous.
      const alices = ownedBy(app.db, alice.id);
      await alices.update(table, spec.change, byId(table, rowId));
      expect(await readRow(table, rowId)).toMatchObject(spec.change);
      await alices.delete(table, byId(table, rowId));
      expect(await readRow(table, rowId)).toBeUndefined();
    });

    it("B can't reach A's rows with a raw condition that has an OR in it", async () => {
      // Found by owner-scoping.property.test.ts: joined to the scope without parentheses, `<x> or id = <A's row>`
      // reads as `(user_id = B and <x>) or id = <A's row>`.
      const [alice, bob] = [await newUser(), await newUser()];
      const row = spec.row(alice.id);
      const rowId = row.id;
      await insertRow(table, row);
      const before = await readRow(table, rowId);
      const { app } = createAppContext();
      const bobs = ownedBy(app.db, bob.id);
      const id = (table as unknown as { id: SQLiteColumn }).id;
      const rawOr = sql`${id} = ${"no-such-row"} or ${id} = ${rowId}`;

      expect(await bobs.select(table, { userId: table.userId }, rawOr)).toEqual([]);
      await bobs.update(table, spec.change, rawOr);
      expect(await readRow(table, rowId)).toEqual(before);
      await bobs.delete(table, rawOr);
      expect(await readRow(table, rowId)).toEqual(before);

      // A's own call with the same condition finds the row, so the checks above aren't vacuous.
      expect(await ownedBy(app.db, alice.id).select(table, { userId: table.userId }, rawOr)).toEqual([
        { userId: alice.id },
      ]);
    });

    it("B can't plant rows in A's account or take A's rows", async () => {
      const [alice, bob] = [await newUser(), await newUser()];
      const { app } = createAppContext();

      const planted = spec.row(alice.id);
      await ownedBy(app.db, bob.id).insert(table, planted as never);
      expect((await readRow(table, planted.id))?.userId).toBe(bob.id);

      const row = spec.row(alice.id);
      await insertRow(table, row);
      await ownedBy(app.db, alice.id).update(table, { ...spec.change, userId: bob.id }, byId(table, row.id));
      expect((await readRow(table, row.id))?.userId).toBe(alice.id);
    });

    it("B can't see or change A's rows through the routes", async () => {
      const [alice, bob] = [await newUser(), await newUser()];
      const row = spec.row(alice.id);
      const rowId = row.id;
      await insertRow(table, row);
      const before = await readRow(table, rowId);

      await spec.routes({ alice, bob, rowId });
      expect(await readRow(table, rowId)).toEqual(before);

      // The account export covers every user-owned table: A's row is in A's file, not B's.
      const exportOf = async (cookie: string) =>
        (await exportCsv.loader(routeArgs(get("/account/export.csv", cookie), createAppContext().context))).text();
      expect(await exportOf(bob.cookie)).not.toContain(rowId);
      expect(await exportOf(alice.cookie)).toContain(rowId);
    });
  });
});
