/**
 * Owner-scoped queries for tables whose rows belong to a user.
 *
 * Every read and write a signed-in user makes on their own rows goes through `ownedBy(db, user.id)`, which adds
 * `where user_id = <user>` to every select, update and delete, and sets `user_id` on every insert. A route can't
 * forget the scope, and an id from the client can only ever match the caller's own rows:
 *
 *   const mine = ownedBy(db, user.id);
 *   const notes = await mine.select(note, { id: note.id, body: note.body }).orderBy(desc(note.createdAt));
 *   await mine.insert(note, { body });
 *   await mine.delete(note, eq(note.id, id));
 *
 * Every user-owned table is listed in USER_OWNED_TABLES. test/workers/data-isolation.test.ts fails when a table
 * that references `user.id` isn't, proves user B can't read, change or delete user A's rows through this helper
 * or through the routes, and fails when a route queries a user-owned table without it.
 *
 * System code that isn't acting for the signed-in user (the Stripe webhook, cron jobs, the owner's /admin counts)
 * uses `db` directly.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { SelectedFields, SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";

import type { Database } from "./client.server";
import { note, purchase, userActivity } from "./schema";

/**
 * Every table whose rows belong to a user, keyed by its export name in schema.ts. Better Auth's own tables (session, account) are
 * not here: Better Auth scopes them itself.
 *
 * The account page's export and delete (when present) and the admin counts read this list, so a table added here is
 * exported, counted and covered by the isolation test.
 */
export const USER_OWNED_TABLES = {
  note,
  /** Rows are written by the Stripe webhook; users only read them. `user_id` is set null when a user is deleted. */
  purchase,
  /** The user's active-day count, written by app/lib/activity.server.ts; users don't read or change it. */
  userActivity,
} as const;

export type UserOwnedTableName = keyof typeof USER_OWNED_TABLES;

/** A table with a `userId` column: the shape `ownedBy` can scope. */
export type OwnedTable = SQLiteTable & { userId: SQLiteColumn };

type InsertValues<T extends OwnedTable> = Omit<T["$inferInsert"], "userId">;
type UpdateValues<T extends OwnedTable> = Partial<Omit<T["$inferInsert"], "userId">>;

export function ownedBy(db: Database, userId: string) {
  if (!userId) throw new Error("ownedBy needs a user id");

  /**
   * `user_id = <user>`, plus the caller's own condition when there is one. The condition goes in parentheses of its
   * own: Drizzle's `and` adds none, so a raw `sql` condition with an OR in it (`a or b`) would otherwise read as
   * `(user_id = <user> and a) or b` and match other users' rows.
   */
  const scope = (table: OwnedTable, where?: SQL): SQL => {
    const owner = eq(table.userId, userId);
    return where ? (and(owner, sql`(${where})`) as SQL) : owner;
  };

  return {
    userId,

    /** The scope as a condition, for queries the helpers below don't cover (joins, aggregates). */
    where: scope,

    /**
     * `select <fields> from <table> where user_id = <user> [and <where>]`. Chain orderBy, limit, offset, get or all
     * (each once).
     */
    select<T extends OwnedTable, F extends SelectedFields>(table: T, fields: F, where?: SQL) {
      return db.select(fields).from(table).where(scope(table, where));
    },

    /** Inserts rows owned by the user. A `userId` in `values` is ignored. */
    insert<T extends OwnedTable>(table: T, values: InsertValues<T> | InsertValues<T>[]) {
      const rows = (Array.isArray(values) ? values : [values]).map((row) => ({ ...row, userId }));
      if (rows.length === 0) throw new Error("ownedBy.insert needs at least one row");
      return db.insert(table).values(rows as T["$inferInsert"][]);
    },

    /** Updates the user's own rows that match `where`. A `userId` in `values` is ignored, so rows can't change hands. */
    update<T extends OwnedTable>(table: T, values: UpdateValues<T>, where?: SQL) {
      const { userId: _ignored, ...set } = values as UpdateValues<T> & { userId?: unknown };
      if (Object.keys(set).length === 0) throw new Error("ownedBy.update needs at least one column to set");
      return db
        .update(table)
        .set(set as T["$inferInsert"])
        .where(scope(table, where));
    },

    /** Deletes the user's own rows that match `where` (all of them when `where` is left out). */
    delete<T extends OwnedTable>(table: T, where?: SQL) {
      return db.delete(table).where(scope(table, where));
    },
  };
}

export type OwnedQueries = ReturnType<typeof ownedBy>;
