import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formRateLimit, waitlist } from "~/db/schema";
import { clientKey, deleteOldAttempts, networkOf, takeAttempt } from "~/lib/rate-limit.server";
import { verifyTurnstile } from "~/lib/turnstile.server";
import { joinWaitlist, PER_NETWORK_PER_HOUR, TOTAL_PER_HOUR } from "~/lib/waitlist.server";
import { action, loader } from "~/routes/home";

import { APP_URL, createAppContext, get, routeArgs, testEnv } from "./helpers";

let nextIp = 0;
const freshIp = () => `203.0.113.${++nextIp}`;

function submission(fields: Record<string, string>, ip = freshIp()) {
  const form = new URLSearchParams(fields);
  const request = new Request(`${APP_URL}/`, {
    method: "POST",
    body: form,
    headers: { "cf-connecting-ip": ip, Origin: APP_URL },
  });
  const data = new FormData();
  for (const [name, value] of form) data.set(name, value);
  return { request, data };
}

async function join(fields: Record<string, string>, options: { ip?: string; env?: Env } = {}) {
  const { app } = createAppContext(options.env);
  const { request, data } = submission(fields, options.ip);
  return joinWaitlist(app, request, data);
}

const rowFor = (email: string) =>
  createAppContext().app.db.select().from(waitlist).where(eq(waitlist.email, email)).get();

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("joining the waitlist", () => {
  it("stores the details, the answer and the traffic source", async () => {
    const result = await join({
      email: "  Owner@Example.Test ",
      name: " Sam Rivera ",
      answer: " A spreadsheet ",
      utmSource: "ads",
    });
    expect(result).toEqual({ joined: true });
    expect(await rowFor("owner@example.test")).toMatchObject({
      name: "Sam Rivera",
      answer: "A spreadsheet",
      utmSource: "ads",
    });
  });

  it("stores empty optional fields as null", async () => {
    await join({ email: "bare@example.test", name: "  ", answer: "" });
    expect(await rowFor("bare@example.test")).toMatchObject({ name: null, answer: null, utmSource: "none" });
  });

  it("answers a repeat sign-up the same way and keeps the first one", async () => {
    await join({ email: "twice@example.test", name: "First" });
    expect(await join({ email: "TWICE@example.test", name: "Second" })).toEqual({ joined: true });
    expect((await rowFor("twice@example.test"))?.name).toBe("First");
  });

  it("files an unknown source as other, and a missing one as none", async () => {
    await join({ email: "made-up@example.test", utmSource: "<script>" });
    await join({ email: "direct@example.test" });
    expect((await rowFor("made-up@example.test"))?.utmSource).toBe("other");
    expect((await rowFor("direct@example.test"))?.utmSource).toBe("none");
  });

  it("keeps each tracked-link channel by name", async () => {
    for (const channel of ["direct-note", "host", "group", "intro", "social"]) {
      await join({ email: `${channel}@example.test`, utmSource: channel.toUpperCase() });
      expect((await rowFor(`${channel}@example.test`))?.utmSource).toBe(channel);
    }
  });

  it("explains bad input and gives the typed values back", async () => {
    const result = await join({ email: "not-an-address", name: "Sam" });
    expect(result).toMatchObject({ joined: false, status: 400, values: { email: "not-an-address", name: "Sam" } });
    expect(await join({ email: "max@example.test", name: "x".repeat(120), answer: "y".repeat(1000) })).toEqual({
      joined: true,
    });
    const long = await join({ email: "long@example.test", name: "x".repeat(121) });
    expect(long).toMatchObject({ joined: false, status: 400 });
    expect(await rowFor("long@example.test")).toBeUndefined();
    const essay = await join({ email: "essay@example.test", answer: "x".repeat(1001) });
    expect(essay).toMatchObject({ joined: false, status: 400 });
    expect(await rowFor("essay@example.test")).toBeUndefined();
  });

  it("stores nothing when the honeypot is filled, but looks successful", async () => {
    expect(await join({ email: "bot@example.test", hp_check: "http://spam.example" })).toEqual({ joined: true });
    expect(await rowFor("bot@example.test")).toBeUndefined();
  });

  it("limits each network, without storing its address", async () => {
    const ip = "198.51.100.7";
    for (let i = 0; i < PER_NETWORK_PER_HOUR; i++) {
      expect(await join({ email: `many${i}@example.test` }, { ip })).toEqual({ joined: true });
    }
    expect(await join({ email: "one-more@example.test" }, { ip })).toMatchObject({ joined: false, status: 429 });
    expect(await join({ email: "elsewhere@example.test" })).toEqual({ joined: true });
    const keys = await createAppContext().app.db.select().from(formRateLimit);
    expect(JSON.stringify(keys)).not.toContain(ip);
  });

  it("limits everyone together", async () => {
    const { db } = createAppContext().app;
    await db.delete(formRateLimit);
    // Half an hour into the window: still full.
    const windowStart = new Date(Date.now() - 30 * 60 * 1000);
    await db.insert(formRateLimit).values({ key: "waitlist:all", count: TOTAL_PER_HOUR, windowStart });
    expect(await join({ email: "flood@example.test" })).toMatchObject({ joined: false, status: 429 });
    await db.delete(formRateLimit);
  });

  it("answers through the route with the matching status", async () => {
    const { context } = createAppContext();
    const { request } = submission({ email: "nope" });
    expect(await action(routeArgs(request, context))).toMatchObject({ init: { status: 400 } });
    expect(loader(routeArgs(get("/?utm_source=direct-note"), context))).toEqual({
      waitlist: { source: "direct-note", turnstileSiteKey: null },
      indexable: false,
    });
  });
});

describe("with Turnstile configured", () => {
  const env = () => testEnv({ TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: "turnstile-test-secret" });

  it("stores a sign-up Cloudflare accepts", async () => {
    const fetchStub = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(Response.json({ success: true })));
    vi.stubGlobal("fetch", fetchStub);
    const result = await join(
      { email: "human@example.test", "cf-turnstile-response": "token" },
      { env: env(), ip: "192.0.2.44" },
    );
    expect(result).toEqual({ joined: true });
    expect(fetchStub).toHaveBeenCalledOnce();
    const [url, init] = fetchStub.mock.calls[0] ?? [];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(init?.method).toBe("POST");
    expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({
      secret: "turnstile-test-secret",
      response: "token",
      remoteip: "192.0.2.44",
    });
  });

  it("refuses a missing token without asking Cloudflare", async () => {
    const fetchStub = vi.fn(() => Promise.resolve(Response.json({ success: true })));
    vi.stubGlobal("fetch", fetchStub);
    expect(await join({ email: "no-token@example.test" }, { env: env() })).toMatchObject({ status: 400 });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("refuses a rejected token", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ success: false })));
    expect(await join({ email: "bad@example.test", "cf-turnstile-response": "t" }, { env: env() })).toMatchObject({
      status: 400,
    });
    expect(await rowFor("bad@example.test")).toBeUndefined();
  });

  it("refuses when Cloudflare answers with an error", async () => {
    // Even an error page that claims success doesn't count.
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ success: true }, { status: 500 })));
    const result = await join({ email: "cf-500@example.test", "cf-turnstile-response": "t" }, { env: env() });
    expect(result).toMatchObject({ joined: false, status: 503 });
    expect(await rowFor("cf-500@example.test")).toBeUndefined();
  });

  it("refuses when Cloudflare can't be reached", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const result = await join({ email: "offline@example.test", "cf-turnstile-response": "t" }, { env: env() });
    expect(result).toMatchObject({ joined: false, status: 503 });
    expect(await rowFor("offline@example.test")).toBeUndefined();
  });
});

describe("the Turnstile check", () => {
  const passing = () => vi.fn((_url: string, _init: RequestInit) => Promise.resolve(Response.json({ success: true })));

  it("passes a token Cloudflare accepts, and sends no address it doesn't have", async () => {
    const fetchStub = passing();
    vi.stubGlobal("fetch", fetchStub);
    expect(await verifyTurnstile({ secretKey: "s", token: "t", ip: null })).toBe("passed");
    const [, init] = fetchStub.mock.calls[0] ?? [];
    expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({ secret: "s", response: "t" });
  });

  it("refuses a token longer than Cloudflare issues, without asking", async () => {
    const fetchStub = passing();
    vi.stubGlobal("fetch", fetchStub);
    expect(await verifyTurnstile({ secretKey: "s", token: "x".repeat(2049), ip: null })).toBe("failed");
    expect(fetchStub).not.toHaveBeenCalled();
    expect(await verifyTurnstile({ secretKey: "s", token: "x".repeat(2048), ip: null })).toBe("passed");
  });
});

describe("rate limit counters", () => {
  it("start over when the window ends", async () => {
    const { db } = createAppContext().app;
    const attempt = (now: number) => takeAttempt(db, { key: "test:window", max: 2, windowMs: 1000, now });
    expect([await attempt(10_000), await attempt(10_100), await attempt(10_200)]).toEqual([true, true, false]);
    expect(await attempt(11_000)).toBe(true);
  });

  it("group an IPv6 customer's addresses", () => {
    expect(networkOf("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2");
    expect(networkOf("2001:0db8:0001:0002::1")).toBe("2001:db8:1:2");
    expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0");
    expect(networkOf("2001:db8::5:6:7:8:9")).toBe("2001:db8:0:5");
    expect(networkOf("203.0.113.9")).toBe("203.0.113.9");
    // An IPv4 address written as IPv6 stays one address, not the whole ::ffff:0:0/64 range.
    expect(networkOf("::ffff:203.0.113.9")).toBe("::ffff:203.0.113.9");
    expect(networkOf("::1")).toBe("0:0:0:0");
  });

  it("are kept for a day, then deleted", async () => {
    const { db } = createAppContext().app;
    const now = Date.UTC(2026, 11, 9);
    const hour = 60 * 60 * 1000;
    await db.insert(formRateLimit).values([
      { key: "test:retention-fresh", count: 1, windowStart: new Date(now - 23 * hour) },
      { key: "test:retention-old", count: 1, windowStart: new Date(now - 25 * hour) },
    ]);
    await deleteOldAttempts(db, now);
    const keys = (await db.select().from(formRateLimit)).map((row) => row.key);
    expect(keys).toContain("test:retention-fresh");
    expect(keys).not.toContain("test:retention-old");
  });

  it("are keyed by purpose and by network, never by raw address", async () => {
    const secret = "test-only-secret-for-client-keys-000000";
    const request = (ip: string) => new Request(`${APP_URL}/`, { headers: { "cf-connecting-ip": ip } });
    const first = await clientKey(request("2001:db8:1:2::1"), secret, "waitlist");
    expect(first).toMatch(/^waitlist:[0-9a-f]{64}$/);
    expect(await clientKey(request("2001:db8:1:2::ffff"), secret, "waitlist")).toBe(first);
    expect(await clientKey(request("2001:db8:1:3::1"), secret, "waitlist")).not.toBe(first);
    // The purpose is hashed too, not only the prefix: another purpose gets an unrelated hash.
    expect(await clientKey(request("2001:db8:1:2::1"), secret, "other")).not.toBe(first.replace("waitlist", "other"));
  });
});
