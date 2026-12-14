/** Where people land after signing in when no other page asked for them. */
export const DEFAULT_REDIRECT = "/dashboard";

const PARSE_ORIGIN = "http://placeholder.invalid";

/**
 * Returns `value` if it is a same-site path (e.g. "/dashboard?tab=1"), otherwise `fallback`.
 * Use it for every user-supplied redirect target (`?redirectTo=`) to prevent open redirects.
 */
export function safeRedirectPath(value: string | null | undefined, fallback = DEFAULT_REDIRECT): string {
  if (!value || typeof value !== "string") return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  // Reject control characters and backslashes, which some browsers normalize into "//".
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback;
  try {
    const url = new URL(value, PARSE_ORIGIN);
    if (url.origin !== PARSE_ORIGIN) return fallback;
    const path = `${url.pathname}${url.search}${url.hash}`;
    // Normalizing folds dot segments, so "/..//evil.example" and "/%2e%2e//evil.example" come out as
    // "//evil.example", which a browser reads as another host. Check the result, not just the input.
    if (!isPlainPath(path)) return fallback;
    return path;
  } catch {
    return fallback;
  }
}

/** A path a browser resolves on this origin: one leading "/", not "//" or "/\", and it stays here when re-parsed. */
function isPlainPath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return false;
  return new URL(path, PARSE_ORIGIN).origin === PARSE_ORIGIN;
}

/** `path` with `?redirectTo=` added, unless the target is the default. For links between the auth pages. */
export function withRedirectTo(path: string, redirectTo: string): string {
  if (redirectTo === DEFAULT_REDIRECT) return path;
  return `${path}?${new URLSearchParams({ redirectTo }).toString()}`;
}

/**
 * The `callbackURL` to give Better Auth for email confirmation links. Better Auth confirms the address, signs the
 * person in and sends them here (with `&error=...` when the link is invalid or expired); the /verify-email loader
 * then forwards them to `redirectTo`.
 */
export function verifyEmailCallbackURL(redirectTo: string): string {
  return withRedirectTo("/verify-email", redirectTo);
}
