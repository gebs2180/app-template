/**
 * Error reporting.
 *
 * Today this only writes a structured log line (Workers Logs keeps it). Sentry goes here once the app has a DSN:
 *   1. npm install @sentry/cloudflare
 *   2. Add SENTRY_DSN to `secrets.required` in every wrangler.jsonc env and `wrangler secret put SENTRY_DSN --env <env>`.
 *   3. Wrap the default export in workers/app.ts with `Sentry.withSentry((env) => ({ dsn: env.SENTRY_DSN, ... }), handler)`.
 *   4. Call `Sentry.captureException(error)` in `reportError` below.
 * Don't add the dependency or the wrapper before a DSN exists: an unconfigured SDK is dead weight.
 */
import { log, serializeError, type LogFields } from "./log.server";

export function reportError(error: unknown, fields?: LogFields): void {
  log.error("error.unhandled", { ...fields, error: serializeError(error) });
}
