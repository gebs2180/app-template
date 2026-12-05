/**
 * Structured JSON logging.
 *
 * Each call writes one object to the console. Workers Logs (observability is on in wrangler.jsonc) indexes the
 * fields, so query by `event`, `requestId`, `status` and so on. workers/handler.ts binds a request context, so every
 * line logged while handling a request carries its requestId without passing it around.
 *
 * Never log secrets, tokens, passwords, cookies or full URLs with query strings: fields whose names look sensitive
 * are redacted, but don't rely on that.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { isRouteErrorResponse } from "react-router";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export interface RequestLogContext {
  requestId: string;
  method?: string;
  path?: string;
}

const requestContext = new AsyncLocalStorage<RequestLogContext>();
const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key|signature/i;

/** Runs `fn` with a request context that every log line inside it will include. */
export function withLogContext<T>(context: RequestLogContext, fn: () => T): T {
  return requestContext.run(context, fn);
}

/**
 * A URL path that is safe to log. Query strings are never logged, and the one path that carries a secret, Better
 * Auth's password reset link (/api/auth/reset-password/<token>), has its token removed.
 */
export function loggablePath(pathname: string): string {
  return pathname.replace(/^(\/api\/auth\/reset-password\/)[^/]+/, "$1[redacted]");
}

/** Drizzle puts a failed query's parameters (tokens, hashes, emails) on a `params:` line of the error message. */
function scrubQueryParams(text: string): string {
  return text.replace(/^params: .*$/gm, "params: [redacted]");
}

function statusLine(status: number, statusText: string): string {
  return `${status} ${statusText}`.trim();
}

/** JSON for a thrown value that isn't an Error, with sensitive field names redacted: never "[object Object]". */
function describeObject(value: object): string {
  try {
    return JSON.stringify(sanitize(value));
  } catch {
    return "Unserializable object";
  }
}

export function serializeError(error: unknown): LogFields {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: scrubQueryParams(error.message),
      stack: error.stack === undefined ? undefined : scrubQueryParams(error.stack),
    };
  }
  // Only the status of a response: bodies, headers and URLs can carry user data or tokens.
  if (error instanceof Response) {
    const { status, statusText } = error;
    return { name: "Response", status, statusText, message: statusLine(status, statusText) };
  }
  // React Router's form of a thrown `data()` or of its own routing errors, which carry the underlying Error.
  if (isRouteErrorResponse(error)) {
    const { status, statusText } = error;
    const cause = "error" in error && error.error instanceof Error ? serializeError(error.error) : undefined;
    const message = [statusLine(status, statusText), cause?.message].filter(Boolean).join(": ");
    return { name: "ErrorResponse", status, statusText, message, stack: cause?.stack };
  }
  if (typeof error === "object" && error !== null) return { message: scrubQueryParams(describeObject(error)) };
  return { message: scrubQueryParams(String(error)) };
}

function sanitize(value: unknown, depth = 0): unknown {
  if (value instanceof Error || value instanceof Response || isRouteErrorResponse(value)) return serializeError(value);
  if (value === null || typeof value !== "object" || depth > 4) return value;
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  const out: LogFields = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : sanitize(inner, depth + 1);
  }
  return out;
}

function write(level: LogLevel, event: string, fields?: LogFields): void {
  const entry = {
    level,
    event,
    time: new Date().toISOString(),
    ...requestContext.getStore(),
    ...(fields ? (sanitize(fields) as LogFields) : {}),
  };
  if (level === "error") console.error(entry);
  else if (level === "warn") console.warn(entry);
  else if (level === "debug") console.debug(entry);
  else console.info(entry);
}

/** `event` is a stable, dot-separated name such as "stripe.webhook.processed"; put details in `fields`. */
export const log = {
  debug: (event: string, fields?: LogFields) => write("debug", event, fields),
  info: (event: string, fields?: LogFields) => write("info", event, fields),
  warn: (event: string, fields?: LogFields) => write("warn", event, fields),
  error: (event: string, fields?: LogFields) => write("error", event, fields),
};
