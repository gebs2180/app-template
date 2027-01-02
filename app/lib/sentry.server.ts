/**
 * Sentry error reporting, off unless the Worker has a SENTRY_DSN secret.
 *
 * - No DSN: the Worker's handlers run unwrapped and `captureError` does nothing. Nothing is sent anywhere.
 * - With a DSN: `withOptionalSentry` (workers/app.ts) runs the handlers inside Sentry's Cloudflare SDK, and
 *   `reportError` (observability.server.ts) sends every 5xx and unhandled exception.
 *
 * Privacy (the app's privacy note promises what's stored and who processes it): the SDK collects no headers,
 * cookies, query strings, bodies, user fields, local variables, source lines or host name (`DATA_COLLECTION`), sends no
 * breadcrumbs (they would repeat log lines) and no tracing, and `scrubEvent` rewrites every string in an event before
 * it leaves: email addresses, key- and token-shaped strings, Drizzle's `params:` lines and query strings are replaced.
 * The request is reduced to its method and a token-free path.
 */
import * as Sentry from "@sentry/cloudflare";

import { loggablePath } from "./log.server";

const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  hostName: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies Sentry.ExhaustiveDataCollection;

/** The DSN, or undefined when error reporting is off. Blank counts as unset. */
export function sentryDsn(env: Pick<Env, "SENTRY_DSN">): string | undefined {
  const dsn = env.SENTRY_DSN?.trim();
  return dsn ? dsn : undefined;
}

export function sentryOptions(env: Env): Sentry.CloudflareOptions | undefined {
  const dsn = sentryDsn(env);
  if (!dsn) return undefined;
  return {
    dsn,
    environment: env.APP_ENV,
    // The release comes from CF_VERSION_METADATA (wrangler.jsonc), the same version id /healthz reports.
    dataCollection: DATA_COLLECTION,
    maxBreadcrumbs: 0,
    beforeBreadcrumb: () => null,
    beforeSend: (event) => scrubEvent(event),
    // No tracing: tracesSampleRate stays unset, so no spans or transactions are recorded or sent.
  };
}

const EMAIL = /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;
/** Stripe, Resend and similar keys, bearer tokens, JWT-like strings, and any long unbroken token. */
const TOKEN =
  /\b(?:(?:sk|rk|pk)_(?:test|live)_[A-Za-z0-9]+|whsec_[A-Za-z0-9]+|re_[A-Za-z0-9_]{8,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*|[A-Za-z0-9_-]{32,})\b/g;
const BEARER = /\b(Bearer|Basic)\s+\S+/gi;
const QUERY = /(https?:\/\/[^\s?#"']+|\/[^\s?#"']*)\?[^\s#"']*/g;
const PARAMS_LINE = /^params: .*$/gm;

/** One string with personal data and secrets replaced. */
export function scrubText(text: string): string {
  return text
    .replace(PARAMS_LINE, "params: [redacted]")
    .replace(QUERY, "$1?[redacted]")
    .replace(/(\/api\/auth\/reset-password\/)[^/\s?#"']+/g, "$1[redacted]")
    .replace(BEARER, "$1 [redacted]")
    .replace(EMAIL, "[email]")
    .replace(TOKEN, "[redacted]");
}

const DROP_KEYS = new Set(["vars", "pre_context", "context_line", "post_context", "cookies", "data", "query_string"]);
/** Sentry's own identifiers, which look like tokens: passed through unchanged. */
const KEEP_KEYS = new Set([
  "event_id",
  "trace_id",
  "span_id",
  "parent_span_id",
  "release",
  "dist",
  "environment",
  "sdk",
  "debug_meta",
]);

function scrubValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return scrubText(value);
  if (value === null || typeof value !== "object" || depth > 12) return value;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (DROP_KEYS.has(key)) continue;
    out[scrubText(key)] = KEEP_KEYS.has(key) ? inner : scrubValue(inner, depth + 1);
  }
  return out;
}

/**
 * The event as it may leave the Worker: no user, breadcrumbs or request details beyond method and path, and every
 * remaining string scrubbed. Pure, so it can be tested without a DSN.
 */
export function scrubEvent<E extends Sentry.Event>(event: E): E {
  const { request, user: _user, breadcrumbs: _breadcrumbs, sdkProcessingMetadata, ...rest } = event;
  const scrubbed = scrubValue(rest, 0) as E;
  // The SDK's own bookkeeping, never sent in the event body. Its sampling context becomes the envelope's trace
  // header, which must keep the DSN's public key; only the transaction name (a route) could carry anything.
  if (sdkProcessingMetadata) {
    const dsc = sdkProcessingMetadata.dynamicSamplingContext as Record<string, unknown> | undefined;
    scrubbed.sdkProcessingMetadata = {
      ...sdkProcessingMetadata,
      ...(dsc
        ? {
            dynamicSamplingContext: {
              ...dsc,
              ...(typeof dsc.transaction === "string" ? { transaction: scrubText(dsc.transaction) } : {}),
            },
          }
        : {}),
    };
  }
  if (request?.url) {
    let path: string;
    try {
      path = loggablePath(new URL(request.url).pathname);
    } catch {
      path = "[unparsed]";
    }
    scrubbed.request = { method: request.method, url: scrubText(path) };
  }
  return scrubbed;
}

/** Sends an error to Sentry when the SDK is running (a DSN is set); otherwise does nothing. */
export function captureError(error: unknown, fields?: Record<string, unknown>): void {
  if (!Sentry.isInitialized()) return;
  const phase = typeof fields?.phase === "string" ? fields.phase : undefined;
  Sentry.captureException(error, { tags: phase ? { phase } : undefined });
}

type FetchHandler = (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;
type ScheduledHandler = (controller: ScheduledController, env: Env, ctx: ExecutionContext) => void | Promise<void>;
export interface WorkerHandlers {
  fetch: FetchHandler;
  scheduled: ScheduledHandler;
}

/**
 * The Worker's handlers, run inside Sentry only when SENTRY_DSN is set. The check is per call, so setting or deleting
 * the secret (which starts a new version) turns reporting on or off with no code change.
 */
export function withOptionalSentry(handlers: WorkerHandlers): WorkerHandlers {
  // withSentry instruments the object it is given; give it a copy so `handlers` stays plain.
  const instrumented = Sentry.withSentry((env: Env) => sentryOptions(env), {
    fetch: handlers.fetch,
    scheduled: handlers.scheduled,
  } satisfies ExportedHandler<Env>);
  return {
    fetch: (request, env, ctx) =>
      sentryDsn(env) ? instrumented.fetch(request, env, ctx) : handlers.fetch(request, env, ctx),
    scheduled: (controller, env, ctx) =>
      sentryDsn(env) ? instrumented.scheduled(controller, env, ctx) : handlers.scheduled(controller, env, ctx),
  };
}
