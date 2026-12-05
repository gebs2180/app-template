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
import { isRouteErrorResponse } from "react-router";

import { log, serializeError, type LogFields } from "./log.server";

/** The status of a thrown or routing-generated response that is the client's fault (4xx), if `error` is one. */
function clientErrorStatus(error: unknown) {
  if (!(error instanceof Response) && !isRouteErrorResponse(error)) return undefined;
  const { status, statusText } = error;
  return status >= 400 && status < 500 ? { status, statusText } : undefined;
}

/**
 * Logs 5xx responses and exceptions as `error.unhandled`. Expected 4xx route responses (bots asking for /.env, a
 * POST to a page without an action) are not errors: they get their own events at a lower level and stay out of error
 * tracking. The path comes from the request's log context, without its query string. React Router's message for these
 * repeats the raw path, so only the status is logged.
 */
export function reportError(error: unknown, fields?: LogFields): void {
  const clientError = clientErrorStatus(error);
  if (clientError) {
    if (clientError.status === 404) log.info("http.not_found", { ...fields, ...clientError });
    else log.warn("http.client_error", { ...fields, ...clientError });
    return;
  }
  log.error("error.unhandled", { ...fields, error: serializeError(error) });
}
