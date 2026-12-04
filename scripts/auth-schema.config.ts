/**
 * Entry point for the Better Auth CLI only. It needs an `auth` export to read the options from; no database
 * connection is made. Regenerate app/db/auth-schema.ts after changing auth options or plugins:
 *
 *   npx auth@1.7.29 generate --config scripts/auth-schema.config.ts --output app/db/auth-schema.ts --yes
 *
 * Keep the version in that command equal to the better-auth version in package.json.
 */
import type { Database } from "../app/db/client.server.ts";
import { createAuth } from "../app/lib/auth-config.server.ts";

export const auth = createAuth({
  db: {} as Database,
  config: {
    appEnv: "local",
    appUrl: "http://localhost:5173",
    authSecret: "schema-generation-only-not-a-real-secret-000000",
    emailFrom: "App <noreply@localhost>",
    resendApiKey: undefined,
    stripe: undefined,
  },
  mailer: { send: async () => {} },
  waitUntil: () => {},
  appName: "App",
});
