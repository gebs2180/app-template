/**
 * The end-to-end run's outbound stub (e2e/harness/outbound.ts) answers the Worker's calls to Stripe, Resend and
 * Turnstile locally. It must be impossible to turn on outside a local run: these tests hold that. The stub is also
 * kept out of every deploy (test/node/e2e-harness.test.ts).
 */
import { describe, expect, it, vi } from "vitest";

import { activeFakeOrigin, decideOutbound, INTERCEPTED_HOSTS, stubbedFetch } from "../../e2e/harness/outbound";

const FAKE = "http://127.0.0.1:5189";
const CALLS = [
  "https://api.stripe.com/v1/checkout/sessions",
  "https://api.resend.com/emails",
  "https://challenges.cloudflare.com/turnstile/v0/siteverify",
];

describe("the end-to-end outbound stub", () => {
  it.each(["preview", "production"])("is off when APP_ENV is %s, even with a fake origin set", async (appEnv) => {
    const settings = { appEnv, fakeOrigin: FAKE };
    expect(activeFakeOrigin(settings)).toBeNull();
    for (const call of CALLS) expect(decideOutbound(call, settings)).toEqual({ action: "pass" });

    // The wrapped fetch hands every call to the real one, untouched.
    const realFetch = vi.fn<typeof fetch>(() => Promise.resolve(new Response("real")));
    const wrapped = stubbedFetch(realFetch, () => settings);
    for (const call of CALLS) {
      const init = { method: "POST", body: "x" };
      await expect(wrapped(call, init).then((response) => response.text())).resolves.toBe("real");
      expect(realFetch).toHaveBeenLastCalledWith(call, init);
    }
    expect(realFetch).toHaveBeenCalledTimes(CALLS.length);
  });

  it.each([undefined, "", "not a url", 5189])("is off locally without a usable fake origin (%s)", (fakeOrigin) => {
    expect(activeFakeOrigin({ appEnv: "local", fakeOrigin })).toBeNull();
    for (const call of CALLS) expect(decideOutbound(call, { appEnv: "local", fakeOrigin })).toEqual({ action: "pass" });
  });

  it.each(["https://fake.example.com", "http://fake.example.com:5189", "https://127.0.0.1:5189", "http://10.0.0.5"])(
    "is off when the fake origin isn't plain http on this computer (%s)",
    (fakeOrigin) => {
      expect(activeFakeOrigin({ appEnv: "local", fakeOrigin })).toBeNull();
    },
  );

  it.each([undefined, null, "", "Local", "LOCAL", "dev", "test"])("is off for any APP_ENV but local (%s)", (appEnv) => {
    expect(activeFakeOrigin({ appEnv, fakeOrigin: FAKE })).toBeNull();
  });

  it("on (local, loopback fake): sends the three services to the fake and refuses every other host", async () => {
    const settings = { appEnv: "local", fakeOrigin: FAKE };
    expect(INTERCEPTED_HOSTS).toEqual(["api.stripe.com", "api.resend.com", "challenges.cloudflare.com"]);
    expect(decideOutbound("https://api.stripe.com/v1/checkout/sessions?expand=x", settings)).toEqual({
      action: "rewrite",
      url: `${FAKE}/api.stripe.com/v1/checkout/sessions?expand=x`,
    });
    expect(decideOutbound("https://api.resend.com/emails", settings)).toEqual({
      action: "rewrite",
      url: `${FAKE}/api.resend.com/emails`,
    });
    expect(decideOutbound(`${FAKE}/anything`, settings)).toEqual({ action: "pass" });
    expect(decideOutbound("https://example.com/", settings)).toEqual({ action: "block", host: "example.com" });

    const realFetch = vi.fn<typeof fetch>(() => Promise.resolve(new Response("fake")));
    const wrapped = stubbedFetch(realFetch, () => settings);
    await wrapped("https://api.resend.com/emails", { method: "POST" });
    expect(realFetch).toHaveBeenLastCalledWith(`${FAKE}/api.resend.com/emails`, { method: "POST" });
    await wrapped(new Request("https://api.stripe.com/v1/checkout/sessions", { method: "POST", body: "a=1" }));
    const sent = realFetch.mock.lastCall?.[0] as Request;
    expect(sent.url).toBe(`${FAKE}/api.stripe.com/v1/checkout/sessions`);
    expect(sent.method).toBe("POST");
    await expect(sent.text()).resolves.toBe("a=1");
    await expect(wrapped("https://example.com/")).rejects.toThrow("outbound call to example.com is blocked");
    expect(realFetch).toHaveBeenCalledTimes(2);
  });
});
