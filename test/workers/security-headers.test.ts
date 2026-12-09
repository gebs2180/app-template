import { describe, expect, it } from "vitest";

import { applySecurityHeaders, createNonce, documentCsp, HSTS, NON_DOCUMENT_CSP } from "~/lib/security-headers.server";

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(";").map((part) => {
      const [name = "", ...values] = part.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

describe("document CSP", () => {
  const nonce = createNonce();
  const policy = directives(documentCsp({ nonce, isDev: false, isHttps: true }));

  it("allows scripts only from this origin or with the per-request nonce", () => {
    expect(policy.get("script-src")).toEqual(["'self'", `'nonce-${nonce}'`]);
  });

  it("can't be framed, and locks down base, objects and frames", () => {
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'none'"]);
    expect(policy.get("object-src")).toEqual(["'none'"]);
    expect(policy.get("frame-src")).toEqual(["'none'"]);
  });

  it("allows Turnstile's script and frame only when Turnstile is configured", () => {
    const withTurnstile = directives(documentCsp({ nonce, isDev: false, isHttps: true, turnstile: true }));
    expect(withTurnstile.get("script-src")).toEqual([
      "'self'",
      `'nonce-${nonce}'`,
      "https://challenges.cloudflare.com",
    ]);
    expect(withTurnstile.get("frame-src")).toEqual(["https://challenges.cloudflare.com"]);
    expect(withTurnstile.get("frame-ancestors")).toEqual(["'none'"]);
  });

  it("lets forms post here and redirect to Stripe Checkout only", () => {
    expect(policy.get("form-action")).toEqual(["'self'", "https://checkout.stripe.com"]);
  });

  it("upgrades insecure requests on https only, and opens the dev websocket only in dev", () => {
    expect(policy.has("upgrade-insecure-requests")).toBe(true);
    const devPolicy = directives(documentCsp({ nonce, isDev: true, isHttps: false }));
    expect(devPolicy.has("upgrade-insecure-requests")).toBe(false);
    expect(devPolicy.get("connect-src")).toEqual(["'self'", "ws:", "wss:"]);
    expect(policy.get("connect-src")).toEqual(["'self'"]);
  });

  it("makes a fresh, unguessable nonce per call", () => {
    expect(createNonce()).not.toBe(createNonce());
    expect(atob(createNonce())).toHaveLength(16);
  });
});

describe("applySecurityHeaders", () => {
  it("sets the baseline and a locked-down CSP for non-documents", () => {
    const headers = new Headers();
    applySecurityHeaders(headers, { isHttps: true });
    expect(Object.fromEntries(headers)).toMatchObject({
      "content-security-policy": NON_DOCUMENT_CSP,
      "strict-transport-security": HSTS,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "strict-origin-when-cross-origin",
      "cross-origin-opener-policy": "same-origin",
      "cache-control": "private, no-store",
    });
    expect(headers.get("Permissions-Policy")).toContain("camera=()");
  });

  it("keeps a route's own CSP and Cache-Control, and skips HSTS on http", () => {
    const headers = new Headers({ "Content-Security-Policy": "default-src 'self'", "Cache-Control": "max-age=60" });
    applySecurityHeaders(headers, { isHttps: false });
    expect(headers.get("Content-Security-Policy")).toBe("default-src 'self'");
    expect(headers.get("Cache-Control")).toBe("max-age=60");
    expect(headers.get("Strict-Transport-Security")).toBeNull();
  });
});
