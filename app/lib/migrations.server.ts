/**
 * The D1 migrations this build expects to be applied. Vite lists `migrations/*.sql` at build time, so a deploy that
 * ran before `db:migrate:<env>` shows up in /healthz (and fails the smoke test) instead of failing quietly.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../db/client.server";

// Only the keys are used: the lazy imports are never called, so the SQL isn't loaded at runtime.
const files = import.meta.glob("../../migrations/*.sql", { query: "?raw" });

export const EXPECTED_MIGRATIONS: readonly string[] = Object.keys(files)
  .map((path) => path.slice(path.lastIndexOf("/") + 1))
  .sort();

/** Names of expected migrations that `wrangler d1 migrations apply` hasn't recorded in `d1_migrations`. */
export async function missingMigrations(db: Database): Promise<string[]> {
  // A database that was never migrated has no d1_migrations table yet: every migration is missing.
  const tables = await db.all<{ name: string }>(
    sql`select name from sqlite_master where type = 'table' and name = 'd1_migrations'`,
  );
  if (tables.length === 0) return [...EXPECTED_MIGRATIONS];
  const rows = await db.all<{ name: string }>(sql`select name from d1_migrations`);
  const applied = new Set(rows.map((row) => row.name));
  return EXPECTED_MIGRATIONS.filter((name) => !applied.has(name));
}
