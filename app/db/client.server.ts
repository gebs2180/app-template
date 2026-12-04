import { drizzle } from "drizzle-orm/d1";

import * as schema from "./schema";

/**
 * The app's database handle. All queries go through Drizzle so the data layer can move to Postgres (Hyperdrive)
 * later: avoid raw D1 calls (`env.DB.prepare`) and SQLite-only SQL where Drizzle has a portable form.
 */
export function createDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

export type Database = ReturnType<typeof createDb>;
