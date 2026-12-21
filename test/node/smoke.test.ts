import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { runSmoke } from "../../scripts/smoke.ts";

type Handler = (path: string, res: ServerResponse) => void;

const SECURE_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'nonce-abc123'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

/** Answers like a healthy app. */
const healthy: Handler = (path, res) => {
  if (path === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json", ...SECURE_HEADERS });
    res.end(JSON.stringify({ status: "ok", environment: "local", version: "v1", commit: "abc1234" }));
  } else if (path === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...SECURE_HEADERS });
    res.end("<!doctype html><title>Home</title>");
  } else if (path === "/dashboard") {
    res.writeHead(302, { Location: "/sign-in?redirectTo=%2Fdashboard", ...SECURE_HEADERS });
    res.end();
  } else if (path === "/api/stripe/webhook") {
    res.writeHead(405, SECURE_HEADERS);
    res.end();
  } else {
    res.writeHead(404);
    res.end();
  }
};

let server: Server | undefined;

async function serve(handler: Handler): Promise<string> {
  server = createServer((req, res) => handler(new URL(req.url ?? "/", "http://x").pathname, res));
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

describe("smoke script", () => {
  it("passes against a healthy app", async () => {
    const results = await runSmoke(await serve(healthy), { attempts: 1 });
    expect(results.map((result) => result.ok)).toEqual([true, true, true, true]);
    expect(results[0]?.detail).toBe("environment local, version v1, commit abc1234");
  });

  it("fails when /healthz reports a problem, and names the failing check", async () => {
    const url = await serve((path, res) => {
      if (path === "/healthz") {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "error", checks: { database: "ok", migrations: ["0002_x.sql"] } }));
      } else healthy(path, res);
    });
    const results = await runSmoke(url, { attempts: 2, delayMs: 0 });
    expect(results[0]).toMatchObject({
      ok: false,
      detail: 'status 503, expected 200 (checks: {"database":"ok","migrations":["0002_x.sql"]})',
    });
  });

  it("fails when the home page lacks security headers", async () => {
    const url = await serve((path, res) => {
      if (path === "/") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<!doctype html>");
      } else healthy(path, res);
    });
    const [, home] = await runSmoke(url, { attempts: 1 });
    expect(home?.ok).toBe(false);
    expect(home?.detail).toContain("frame-ancestors");
    expect(home?.detail).toContain("X-Content-Type-Options");
  });

  it("fails when the dashboard is open to anonymous visitors", async () => {
    const url = await serve((path, res) => {
      if (path === "/dashboard") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("secret dashboard");
      } else healthy(path, res);
    });
    const results = await runSmoke(url, { attempts: 1 });
    expect(results[2]).toMatchObject({ ok: false, detail: "status 200, expected a redirect" });
  });

  it("reports an unreachable app instead of throwing", async () => {
    const url = await serve(healthy);
    await new Promise((resolve) => server?.close(resolve));
    const results = await runSmoke(url, { attempts: 1 });
    expect(results.every((result) => !result.ok)).toBe(true);
  });

  it("fails when a page with “Choose plan” also carries a payment link", async () => {
    const page = (body: string) =>
      serve((path, res) => {
        if (path === "/") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...SECURE_HEADERS });
          res.end(body);
        } else healthy(path, res);
      });
    const withLink = await page('<button>Choose plan</button><a href="https://buy.stripe.com/test_x">Pay now</a>');
    expect((await runSmoke(withLink, { attempts: 1 }))[1]).toMatchObject({
      ok: false,
      detail: "“Choose plan” is on the page beside a payment link: https://buy.stripe.com/test_x",
    });
    await new Promise((resolve) => server?.close(resolve));

    const withoutLink = await page('<button>Choose plan</button><a href="#waitlist">Join the waitlist</a>');
    expect((await runSmoke(withoutLink, { attempts: 1 }))[1]).toMatchObject({ ok: true });
  });
});
