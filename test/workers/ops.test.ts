import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getAuth } from "~/lib/auth.server";
import { log, loggablePath, serializeError, withLogContext } from "~/lib/log.server";
import { EXPECTED_MIGRATIONS } from "~/lib/migrations.server";
import { loader as healthz } from "~/routes/healthz";

import { createAppContext, get, routeArgs, testEnv } from "./helpers";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("/healthz", () => {
  it("answers 200 when D1 answers", async () => {
    const { context } = createAppContext();
    const response = await healthz(routeArgs(get("/healthz"), context));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ status: "ok", environment: "local", checks: { database: "ok" } });
  });

  it("answers 503 and names the migration when one in this build isn't applied", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(EXPECTED_MIGRATIONS).toContain("0001_purchase_refunds.sql");
    const latest = EXPECTED_MIGRATIONS.at(-1) ?? "";
    const { context } = createAppContext();
    const row = await env.DB.prepare("select * from d1_migrations where name = ?").bind(latest).first();
    expect(row).not.toBeNull();
    await env.DB.prepare("delete from d1_migrations where name = ?").bind(latest).run();
    try {
      const response = await healthz(routeArgs(get("/healthz"), context));
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ status: "error", checks: { migrations: [latest] } });
    } finally {
      await env.DB.prepare("insert into d1_migrations (id, name, applied_at) values (?, ?, ?)")
        .bind(row?.id, row?.name, row?.applied_at)
        .run();
    }
    expect((await healthz(routeArgs(get("/healthz"), context))).status).toBe(200);
  });

  it("answers 503 when D1 doesn't", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const brokenDb = {
      prepare: () => {
        throw new Error("D1 is down");
      },
    };
    const { context } = createAppContext(testEnv({ DB: brokenDb }));
    const response = await healthz(routeArgs(get("/healthz"), context));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "error", checks: { database: "error" } });
  });
});

describe("structured logging", () => {
  it("writes one object per line with the request context and redacts sensitive fields", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    withLogContext({ requestId: "req-1", method: "POST", path: "/api/auth/sign-in/email" }, () => {
      log.info("auth.example", {
        email: "someone@example.test",
        password: "hunter2",
        nested: { sessionToken: "abc", apiKey: "re_123", count: 2 },
      });
    });
    expect(info).toHaveBeenCalledOnce();
    const entry = info.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(entry).toMatchObject({
      level: "info",
      event: "auth.example",
      requestId: "req-1",
      method: "POST",
      path: "/api/auth/sign-in/email",
      email: "someone@example.test",
      password: "[redacted]",
      nested: { sessionToken: "[redacted]", apiKey: "[redacted]", count: 2 },
    });
    expect(typeof entry.time).toBe("string");
  });

  it("serializes errors", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    log.error("something.failed", { error: new Error("nope") });
    expect(error.mock.calls[0]?.[0]).toMatchObject({ error: { name: "Error", message: "nope" } });
  });

  it("never writes a thrown response or object as [object Object]", () => {
    expect(serializeError(new Response(null, { status: 502, statusText: "Bad Gateway" }))).toMatchObject({
      status: 502,
      message: "502 Bad Gateway",
    });
    expect(serializeError({ code: 7, sessionToken: "abc" })).toEqual({
      message: '{"code":7,"sessionToken":"[redacted]"}',
    });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(serializeError(circular).message).toBe("Unserializable object");

    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    log.info("upstream.answered", { response: new Response(null, { status: 429, statusText: "Too Many Requests" }) });
    expect(info.mock.calls[0]?.[0]).toMatchObject({ response: { message: "429 Too Many Requests" } });
  });

  it("keeps reset tokens and query parameters out of log lines", () => {
    expect(loggablePath("/api/auth/reset-password/AbCdEf123456")).toBe("/api/auth/reset-password/[redacted]");
    expect(loggablePath("/dashboard")).toBe("/dashboard");

    const queryError = new Error('Failed query: insert into "session" values (?, ?)\nparams: sess_123,secret-token');
    const serialized = serializeError(queryError);
    expect(serialized.message).toBe('Failed query: insert into "session" values (?, ?)\nparams: [redacted]');
    expect(serialized.stack).not.toContain("secret-token");
  });

  it("sends Better Auth's own messages through the same logger", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = createAppContext();
    await expect(
      getAuth(app).api.signInEmail({ body: { email: "nobody@example.test", password: "not-the-password-0" } }),
    ).rejects.toThrow();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ level: "warn", event: "better-auth", message: "User not found" }),
    );
  });
});
