import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ErrorEvent } from "@sentry/cloudflare";

import { reportError } from "~/lib/observability.server";
import { scrubEvent, scrubText, sentryOptions, withOptionalSentry, type WorkerHandlers } from "~/lib/sentry.server";

import { APP_URL, testEnv } from "./helpers";

/** A made-up DSN: the ingest host doesn't exist, and fetch is stubbed anyway. */
const FAKE_DSN = "https://0123456789abcdef0123456789abcdef@sentry.example.test/42";

afterEach(() => {
  vi.restoreAllMocks();
});

function quietConsole() {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
}

function handlers(fetchImpl: WorkerHandlers["fetch"]): WorkerHandlers {
  return { fetch: vi.fn(fetchImpl), scheduled: vi.fn(() => undefined) };
}

describe("Sentry without a DSN", () => {
  it("has no options, so the SDK is never set up", () => {
    expect(sentryOptions(testEnv())).toBeUndefined();
    expect(sentryOptions(testEnv({ SENTRY_DSN: "   " }))).toBeUndefined();
  });

  it("runs the handlers unwrapped and sends nothing, even for an unhandled error", async () => {
    quietConsole();
    const outbound = vi.spyOn(globalThis, "fetch");
    const plain = handlers(() => {
      reportError(new Error("boom"), { phase: "request" });
      return Promise.resolve(new Response("ok"));
    });
    const worker = withOptionalSentry(plain);
    const env = testEnv();
    const ctx = createExecutionContext();
    const request = new Request(`${APP_URL}/`);

    const response = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);

    expect(await response.text()).toBe("ok");
    expect(plain.fetch).toHaveBeenCalledWith(request, env, ctx);
    expect(outbound).not.toHaveBeenCalled();

    const controller = createScheduledController({ scheduledTime: Date.now(), cron: "0 8 * * *" });
    await worker.scheduled(controller, env, ctx);
    expect(plain.scheduled).toHaveBeenCalledWith(controller, env, ctx);
  });
});

describe("Sentry with a DSN", () => {
  it("collects no headers, cookies, bodies or user fields, and drops breadcrumbs and tracing", () => {
    const options = sentryOptions(testEnv({ SENTRY_DSN: FAKE_DSN }));
    expect(options).toMatchObject({
      dsn: FAKE_DSN,
      environment: "local",
      maxBreadcrumbs: 0,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: { request: false, response: false },
        httpBodies: [],
        urlQueryParams: false,
        databaseQueryData: false,
        hostName: false,
        stackFrameVariables: false,
        frameContextLines: 0,
      },
    });
    expect(options?.tracesSampleRate).toBeUndefined();
    expect(options?.beforeBreadcrumb?.({ message: "x" })).toBeNull();
  });

  it("sends an unhandled error, scrubbed, through the Worker's own fetch", async () => {
    quietConsole();
    const sent: string[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith("https://sentry.example.test/")) return realFetch(input, init);
      sent.push(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as ArrayBuffer));
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const worker = withOptionalSentry(
      handlers(() => {
        reportError(new Error("Sign-up failed for jane@example.test with token abcdefghijklmnopqrstuvwxyz0123456789"), {
          phase: "request",
        });
        return Promise.resolve(new Response("error", { status: 500 }));
      }),
    );
    const ctx = createExecutionContext();
    const request = new Request(
      `${APP_URL}/api/auth/reset-password/secret-token-value?callbackURL=%2Fx&email=a%40b.c`,
      {
        method: "POST",
        headers: { Cookie: "better-auth.session_token=abc", Authorization: "Bearer xyz" },
        body: "email=jane%40example.test&password=hunter2hunter2hunter2",
      },
    );

    const response = await worker.fetch(request, testEnv({ SENTRY_DSN: FAKE_DSN }), ctx);
    // The SDK sends when the response has been read, as the runtime does with a real one.
    await response.text();
    await waitOnExecutionContext(ctx);

    const body = sent.join("\n");
    expect(body).toContain("Sign-up failed for [email] with token [redacted]");
    expect(body).toContain("/api/auth/reset-password/[redacted]");
    for (const leak of ["jane", "example.test", "abcdefghijklmnopqrstuvwxyz0123456789", "secret-token-value"]) {
      expect(body).not.toContain(leak);
    }
    for (const leak of ["hunter2", "session_token", "Bearer", "callbackURL", "a@b.c"]) {
      expect(body).not.toContain(leak);
    }
  });
});

describe("scrubbing", () => {
  it("replaces addresses, keys, tokens, query strings and query parameters", () => {
    expect(scrubText("mail to Jane.Doe+x@Example.co.uk failed")).toBe("mail to [email] failed");
    expect(scrubText(`key ${["sk", "test", "abc123"].join("_")} and ${["whsec", "abc"].join("_")}`)).toBe(
      "key [redacted] and [redacted]",
    );
    expect(scrubText("Authorization: Bearer abc.def")).toBe("Authorization: Bearer [redacted]");
    expect(scrubText("GET https://x.test/verify?token=abc&callbackURL=/ 500")).toBe(
      "GET https://x.test/verify?[redacted] 500",
    );
    expect(scrubText("Failed query: select 1\nparams: jane@example.test,hash")).toBe(
      "Failed query: select 1\nparams: [redacted]",
    );
    expect(scrubText("ordinary words stay")).toBe("ordinary words stay");
  });

  it("drops the user, breadcrumbs, request details and stack-frame variables and source lines", () => {
    const event = {
      event_id: "0123456789abcdef0123456789abcdef",
      release: "8f9e7d6c-5b4a-4321-9876-0123456789ab",
      user: { email: "jane@example.test", ip_address: "203.0.113.9" },
      breadcrumbs: [{ message: "jane@example.test signed up" }],
      request: {
        method: "POST",
        url: "https://app.test/api/auth/reset-password/tok123?x=1",
        headers: { cookie: "session=1" },
        cookies: { session: "1" },
        data: "email=jane%40example.test",
        query_string: "x=1",
      },
      extra: { note: "for jane@example.test" },
      exception: {
        values: [
          {
            type: "Error",
            value: "no row for jane@example.test",
            stacktrace: {
              frames: [{ filename: "app.js", lineno: 3, vars: { email: "jane@example.test" }, context_line: "x" }],
            },
          },
        ],
      },
    } as unknown as ErrorEvent;

    const scrubbed = scrubEvent(event);

    expect(scrubbed.user).toBeUndefined();
    expect(scrubbed.breadcrumbs).toBeUndefined();
    expect(scrubbed.request).toEqual({ method: "POST", url: "/api/auth/reset-password/[redacted]" });
    expect(scrubbed.extra).toEqual({ note: "for [email]" });
    expect(scrubbed.exception?.values?.[0]?.value).toBe("no row for [email]");
    expect(scrubbed.exception?.values?.[0]?.stacktrace?.frames?.[0]).toEqual({ filename: "app.js", lineno: 3 });
    // Sentry's own ids look like tokens but are kept.
    expect(scrubbed.event_id).toBe(event.event_id);
    expect(scrubbed.release).toBe(event.release);
    expect(JSON.stringify(scrubbed)).not.toContain("jane");
  });
});
