/**
 * The end-to-end run's outbound stub: where the Worker's own calls to Stripe, Turnstile and the shared mail Worker go
 * during a test run. It is installed only by the test-only Worker entry (./worker.ts), which only vite.e2e.config.ts
 * builds; the deployed Worker's entry is workers/app.ts and never imports this file.
 *
 * Even inside that test build it is off unless APP_ENV is "local" AND E2E_FAKE_ORIGIN is a loopback address, so a
 * preview or production environment can't turn it on. test/workers/e2e-harness.test.ts holds this.
 *
 * No Node or Workers imports: the Vitest workers project loads it too.
 */
import type { MailBinding, MailResult } from "../../app/lib/mail-binding";

/** The services the app calls over HTTP. With the stub on, each is answered by the local fake at `/<host><path>`. */
export const INTERCEPTED_HOSTS = ["api.stripe.com", "challenges.cloudflare.com"] as const;

export interface OutboundSettings {
  /** The Worker's APP_ENV. */
  appEnv: unknown;
  /** The Worker's E2E_FAKE_ORIGIN: the local fake's origin, e.g. "http://127.0.0.1:5189". */
  fakeOrigin: unknown;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The fake's origin when the stub may run, otherwise null: local only, and only toward this computer. */
export function activeFakeOrigin({ appEnv, fakeOrigin }: OutboundSettings): URL | null {
  if (appEnv !== "local" || typeof fakeOrigin !== "string" || fakeOrigin === "") return null;
  let origin: URL;
  try {
    origin = new URL(fakeOrigin);
  } catch {
    return null;
  }
  if (origin.protocol !== "http:" || !LOOPBACK.has(origin.hostname)) return null;
  return origin;
}

export type OutboundDecision =
  /** Stub off: the call goes out untouched. */
  | { action: "pass" }
  /** An intercepted service: send the call to the local fake instead. */
  | { action: "rewrite"; url: string }
  /** Stub on and the host isn't this computer: refuse, so a test run can't reach the network. */
  | { action: "block"; host: string };

export function decideOutbound(target: string, settings: OutboundSettings): OutboundDecision {
  const fake = activeFakeOrigin(settings);
  if (!fake) return { action: "pass" };
  const url = new URL(target);
  if (INTERCEPTED_HOSTS.some((host) => host === url.hostname)) {
    return { action: "rewrite", url: `${fake.origin}/${url.hostname}${url.pathname}${url.search}` };
  }
  if (LOOPBACK.has(url.hostname)) return { action: "pass" };
  return { action: "block", host: url.hostname };
}

/** Wraps `fetch` with the stub. `settings` is read on every call, so it follows the Worker's env. */
export function stubbedFetch(realFetch: typeof fetch, settings: () => OutboundSettings): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit) => {
    const target = input instanceof Request ? input.url : String(input);
    const decision = decideOutbound(target, settings());
    switch (decision.action) {
      case "pass":
        return realFetch(input, init);
      case "rewrite":
        return realFetch(input instanceof Request ? new Request(decision.url, input) : decision.url, init);
      case "block":
        return Promise.reject(new Error(`End-to-end run: outbound call to ${decision.host} is blocked (no network).`));
    }
  };
}

/**
 * Stands in for the `MAIL` binding, so the run sends through the app's deployed email path: each message goes to the
 * local fake. Undefined whenever the stub is off. `realFetch` is the unwrapped fetch.
 */
export function stubbedMail(realFetch: typeof fetch, settings: OutboundSettings): MailBinding | undefined {
  const fake = activeFakeOrigin(settings);
  if (!fake) return undefined;
  return {
    async send(message) {
      const response = await realFetch(`${fake.origin}/autoshed-mail/send`, {
        method: "POST",
        body: JSON.stringify(message),
      });
      return response.json<MailResult>();
    },
  };
}
