import { fileURLToPath } from "node:url";

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const appDir = fileURLToPath(new URL("./app", import.meta.url));

/**
 * Fake, test-only values. They replace whatever is in .dev.vars, so tests never use a developer's real keys and
 * never depend on them. Nothing reaches Stripe (tests stub outbound fetch) or the mail Worker (no binding locally).
 * The Stripe-looking values are built from parts so secret scanners don't flag a fake.
 */
const TEST_SECRETS = {
  BETTER_AUTH_SECRET: "test-only-better-auth-secret-not-used-anywhere-else",
  STRIPE_SECRET_KEY: ["sk", "test", "vitestOnlyNotARealKey0000"].join("_"),
  STRIPE_WEBHOOK_SECRET: ["whsec", "vitestOnlyNotARealSecret0000"].join("_"),
  ADMIN_EMAILS: "admin@example.test",
  TURNSTILE_SECRET_KEY: "",
};

/** Every switch on, as in a new app; tests that need one off override it with `testEnv`. */
const TEST_VARS = {
  WAITLIST_ENABLED: "true",
  ACCESS_MODE: "open",
  CHECKOUT_ENABLED: "true",
  EARLY_ACCESS_BANNER: "false",
  // Off: it needs checkout off, and the checkout tests need it on. test/workers/price-click.test.ts turns it on.
  PRICE_CLICK_PLANS: "",
  TURNSTILE_SITE_KEY: "",
};

/** The property tests' seed and replay path (test/workers/property.ts), passed through when set. */
const PROPERTY_TEST_VARS = {
  FAST_CHECK_SEED: process.env.FAST_CHECK_SEED ?? "",
  FAST_CHECK_PATH: process.env.FAST_CHECK_PATH ?? "",
};

export default defineConfig({
  test: {
    // Show console output only for failing tests.
    silent: "passed-only",
    projects: [
      {
        // Code that runs in the Workers runtime (workerd), with a real local D1 database per test file.
        // stripe-node ships source maps without their sources, so Vite warns about ~200 files. Errors still show.
        logLevel: "error",
        resolve: { alias: { "~": appDir } },
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
              bindings: {
                ...TEST_SECRETS,
                ...TEST_VARS,
                ...PROPERTY_TEST_VARS,
                TEST_MIGRATIONS: await readD1Migrations("./migrations"),
              },
            },
          })),
        ],
        test: {
          name: "workers",
          include: ["test/workers/**/*.test.{ts,tsx}"],
          setupFiles: ["./test/workers/setup.ts"],
        },
      },
      {
        // Scripts and repository checks that run in Node.
        test: {
          name: "node",
          include: ["test/node/**/*.test.ts"],
          environment: "node",
        },
      },
    ],
  },
});
