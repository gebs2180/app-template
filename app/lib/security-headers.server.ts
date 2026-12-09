/**
 * Security headers.
 *
 * - HTML documents get a nonce-based CSP from app/entry.server.tsx (`documentCsp`).
 * - Every Worker response gets the baseline headers from `applySecurityHeaders` (workers/handler.ts), plus a locked-down
 *   CSP when it has none (JSON, redirects, plain text).
 * - Static assets don't run the Worker; public/_headers covers them.
 *
 * Adding a third-party script, font, image host or form target? Add its origin to the matching directive below,
 * and nowhere else. Keep 'unsafe-inline' and 'unsafe-eval' out of script-src.
 */

export interface CspOptions {
  nonce: string;
  /** Vite dev server: allows its HMR websocket. */
  isDev: boolean;
  isHttps: boolean;
  /** Turnstile is configured (the landing-page stack's spam check): allows its script and the frame it runs in. */
  turnstile?: boolean;
}

/** Cloudflare Turnstile, the waitlist form's spam check: its script and the frame it runs in. */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/** Hosts the browser may submit forms to (redirects after a form POST count). Stripe Checkout is one. */
const FORM_ACTION_HOSTS = ["https://checkout.stripe.com"];

export function documentCsp({ nonce, isDev, isHttps, turnstile = false }: CspOptions): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", `'nonce-${nonce}'`, ...(turnstile ? [TURNSTILE_ORIGIN] : [])],
    // React renders `style` attributes and Vite injects <style> in dev; style injection can't run script.
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:"],
    "font-src": ["'self'", "data:"],
    "connect-src": isDev ? ["'self'", "ws:", "wss:"] : ["'self'"],
    "form-action": ["'self'", ...FORM_ACTION_HOSTS],
    "frame-ancestors": ["'none'"],
    "frame-src": turnstile ? [TURNSTILE_ORIGIN] : ["'none'"],
    "base-uri": ["'none'"],
    "object-src": ["'none'"],
    "worker-src": ["'self'"],
    "manifest-src": ["'self'"],
  };
  const policy = Object.entries(directives).map(([name, values]) => `${name} ${values.join(" ")}`);
  if (isHttps) policy.push("upgrade-insecure-requests");
  return policy.join("; ");
}

/** CSP for responses that aren't HTML documents: nothing may load, nothing may frame it. */
export const NON_DOCUMENT_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

export const HSTS = "max-age=63072000; includeSubDomains";

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function applySecurityHeaders(headers: Headers, options: { isHttps: boolean }): void {
  if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", NON_DOCUMENT_CSP);
  if (options.isHttps) headers.set("Strict-Transport-Security", HSTS);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set(
    "Permissions-Policy",
    "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
  );
  // Pages can show a signed-in user's data, so nothing may be stored by shared caches by default.
  // A route that is safe to cache sets its own Cache-Control (React Router `headers` export).
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "private, no-store");
}
