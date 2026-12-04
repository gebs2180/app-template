import { defineConfig } from "drizzle-kit";

/**
 * drizzle-kit only generates SQL migration files here (`npm run db:generate`). Wrangler applies them
 * (`npm run db:migrate:local`, `db:migrate:preview`, `db:migrate:production`), so no database credentials are
 * needed. `out` must match `migrations_dir` in wrangler.jsonc.
 */
export default defineConfig({
  dialect: "sqlite",
  schema: "./app/db/schema.ts",
  out: "./migrations",
  casing: "snake_case",
  strict: true,
  verbose: true,
});
