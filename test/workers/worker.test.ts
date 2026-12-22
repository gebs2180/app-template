import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import { getApp } from "~/lib/app-context.server";

import { createFetchHandler, type RouterRequestHandler } from "../../workers/handler";
import { APP_URL, testEnv } from "./helpers";

const LIVE_KEY = ["sk", "live", "workerTestOnly0000"].join("_");

async function run(handler: RouterRequestHandler, request: Request, env = testEnv()) {
  const ctx = createExecutionContext();
  const response = await createFetchHandler(handler)(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

function expectBaselineHeaders(response: Response) {
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  expect(response.headers.get("X-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);
}

describe("worker fetch handler", () => {
  it("runs React Router with the app context and adds security headers", async () => {
    const handler = vi.fn<RouterRequestHandler>((_request, context) => {
      const app = getApp(context);
      return Promise.resolve(Response.json({ appEnv: app.config.appEnv, hasDb: Boolean(app.db) }));
    });
    const response = await run(handler, new Request(`${APP_URL}/`));

    expect(handler).toHaveBeenCalledOnce();
    expect(await response.json()).toEqual({ appEnv: "local", hasDb: true });
    expectBaselineHeaders(response);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    // HSTS is meaningless (and ignored) over plain http.
    expect(response.headers.get("Strict-Transport-Security")).toBeNull();
  });

  it("adds HSTS over https and keeps a page's own CSP and caching", async () => {
    const pageCsp = "default-src 'self'; script-src 'self' 'nonce-abc'; frame-ancestors 'none'";
    const handler: RouterRequestHandler = () =>
      Promise.resolve(
        new Response("<!doctype html>", {
          headers: { "Content-Security-Policy": pageCsp, "Cache-Control": "public, max-age=60" },
        }),
      );
    const response = await run(handler, new Request("https://localhost:5173/"));

    expect(response.headers.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains");
    expect(response.headers.get("Content-Security-Policy")).toBe(pageCsp);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
  });

  it("forwards cookies set during the request, even on a redirect", async () => {
    const handler: RouterRequestHandler = (_request, context) => {
      getApp(context).responseHeaders.append("Set-Cookie", "session=refreshed; Path=/; HttpOnly");
      return Promise.resolve(Response.redirect(`${APP_URL}/dashboard`, 302));
    };
    const response = await run(handler, new Request(`${APP_URL}/sign-in`));

    expect(response.status).toBe(302);
    expect(response.headers.getSetCookie()).toEqual(["session=refreshed; Path=/; HttpOnly"]);
  });

  it("refuses to serve with a live Stripe key and says which setting is wrong", async () => {
    const handler = vi.fn<RouterRequestHandler>();
    const response = await run(handler, new Request(`${APP_URL}/`), testEnv({ STRIPE_SECRET_KEY: LIVE_KEY }));
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(handler).not.toHaveBeenCalled();
    expect(body).toContain("STRIPE_SECRET_KEY is a live key");
    expect(body).not.toContain(LIVE_KEY);
    expectBaselineHeaders(response);
  });

  it("refuses a live key in production without the flag, and gives no details", async () => {
    const handler = vi.fn<RouterRequestHandler>();
    const env = testEnv({
      APP_ENV: "production",
      APP_URL: "https://app.example.com",
      EMAIL_FROM: "App <noreply@autoshed.app>",
      MAIL: { send: () => Promise.resolve({ ok: true, id: undefined }) },
      STRIPE_SECRET_KEY: LIVE_KEY,
    });
    const response = await run(handler, new Request("https://app.example.com/"), env);

    expect(response.status).toBe(500);
    expect(handler).not.toHaveBeenCalled();
    expect(await response.text()).toBe("Service unavailable: configuration error.\n");
  });

  it("refuses to serve the local environment on a public hostname", async () => {
    const handler = vi.fn<RouterRequestHandler>();
    const response = await run(handler, new Request("https://app-template.example.workers.dev/"));

    expect(response.status).toBe(500);
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers 500 with security headers when rendering throws", async () => {
    const handler: RouterRequestHandler = () => Promise.reject(new Error("boom"));
    const response = await run(handler, new Request(`${APP_URL}/`));

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("Internal server error.\n");
    expectBaselineHeaders(response);
  });
});
