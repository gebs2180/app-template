/**
 * The account page's two promises: export my data, delete my account.
 *
 * - The export holds the user's account fields, their sessions and sign-in methods (without tokens or hashes) and every row of every table in
 *   USER_OWNED_TABLES, read through `ownedBy`. Nothing about anyone else.
 * - Deletion runs in Better Auth (`/delete-user`, password required, see auth-config.server.ts). Deleting the user
 *   row deletes or unlinks every user-owned row through its foreign key (`onDelete: "cascade"`, or `"set null"` for
 *   purchases, kept as anonymous payment records). `deleteAccountLeftovers`, run just before, removes what holds their
 *   address or id without a foreign key: their waitlist entry and any pending password reset.
 */
import { eq, getTableColumns, getTableName } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import type { Database } from "../db/client.server";
import { ownedBy, USER_OWNED_TABLES, type OwnedTable } from "../db/owned.server";
import { account, session, user, verification, waitlist } from "../db/schema";
import { toCsv } from "./csv";

/** A cell for any column value: dates as ISO 8601 (UTC), empty for null. */
function cellOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return JSON.stringify(value);
}

interface Section {
  name: string;
  columns: Record<string, SQLiteColumn>;
  rows: Record<string, unknown>[];
}

/** Session columns that are safe to hand back: never the session token. */
const { token: _token, ...sessionColumns } = getTableColumns(session);
/** Sign-in method columns that are safe to hand back: never the password hash or a provider's tokens. */
const {
  password: _password,
  accessToken: _accessToken,
  refreshToken: _refreshToken,
  idToken: _idToken,
  ...accountColumns
} = getTableColumns(account);

/**
 * Everything stored about the user, as one CSV file: a section per table (its name on a line of its own, then a
 * header row of column names, then the rows), with a blank line between sections. Cells are defused (see csv.ts).
 */
export async function exportAccountCsv(db: Database, userId: string): Promise<string> {
  const mine = ownedBy(db, userId);
  const userColumns = getTableColumns(user);
  const sections: Section[] = [
    { name: "account", columns: userColumns, rows: await db.select(userColumns).from(user).where(eq(user.id, userId)) },
    {
      name: "sessions",
      columns: sessionColumns,
      rows: await db.select(sessionColumns).from(session).where(eq(session.userId, userId)),
    },
    {
      name: "sign_in_methods",
      columns: accountColumns,
      rows: await db.select(accountColumns).from(account).where(eq(account.userId, userId)),
    },
  ];
  for (const table of Object.values(USER_OWNED_TABLES) as OwnedTable[]) {
    const columns = getTableColumns(table) as Record<string, SQLiteColumn>;
    sections.push({ name: getTableName(table), columns, rows: await mine.select(table, columns) });
  }

  const lines: string[][] = [];
  for (const [index, { name, columns, rows }] of sections.entries()) {
    if (index > 0) lines.push([]);
    const keys = Object.keys(columns);
    lines.push([name]);
    lines.push(keys.map((key) => columns[key]?.name ?? key));
    for (const row of rows) lines.push(keys.map((key) => cellOf(row[key])));
  }
  return toCsv(lines);
}

/**
 * Before Better Auth deletes the user: their waitlist entry (matched on the confirmed address they signed in with) and
 * any password reset still pending for them. Everything else went with the user row.
 */
export async function deleteAccountLeftovers(db: Database, deleted: { id: string; email: string }): Promise<void> {
  await db.batch([
    db.delete(waitlist).where(eq(waitlist.email, deleted.email.trim().toLowerCase())),
    db.delete(verification).where(eq(verification.value, deleted.id)),
  ]);
}
