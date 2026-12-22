/**
 * The end-to-end run's outbound stub (e2e/harness/outbound.ts) answers the Worker's calls to Stripe, Turnstile and
 * the shared mail Worker locally. It must be impossible to turn on outside a local run: these tests hold that. The stub is also
 * kept out of every deploy (test/node/e2e-harness.test.ts).
 */
import { describe, expect, it, vi } from "vitest";

import {
  activeFakeOrigin,
  decideOutbound,
  INTERCEPTED_HOSTS,
  stubbedFetch,
  stubbedMail,
} from "../../e2e/harness/outbound";

const FAKE = "http://127.0.0.1:5189";
const CALLS = [
  "https://api.stripe.com/v1/checkout/sessions",
  "https://challenges.cloudflare.com/turnstile/v0/siteverify",
];
const EMAIL = { from: "App <noreply@autoshed.app>", to: "u@example.test", subject: "s", text: "t", html: "h" };

describe("the end-to-end outbound stub", () => {
  it.each(["preview", "production"])("is off when APP_ENV is %s, even with a fake origin set", async (appEnv) => {
    const settings = { appEnv, fakeOrigin: FAKE };
    expect(activeFakeOrigin(settings)).toBeNull();
    for (const call of CALLS) expect(decideOutbound(call, settings)).toEqual({ action: "pass" });
    expect(stubbedMail(fetch, settings)).toBeUndefined();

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
    expect(stubbedMail(fetch, { appEnv: "local", fakeOrigin })).toBeUndefined();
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

  it("on (local, loopback fake): sends Stripe and Turnstile to the fake and refuses every other host", async () => {
    const settings = { appEnv: "local", fakeOrigin: FAKE };
    expect(INTERCEPTED_HOSTS).toEqual(["api.stripe.com", "challenges.cloudflare.com"]);
    expect(decideOutbound("https://api.stripe.com/v1/checkout/sessions?expand=x", settings)).toEqual({
      action: "rewrite",
      url: `${FAKE}/api.stripe.com/v1/checkout/sessions?expand=x`,
    });
    // The app has no Resend key: only the mail Worker calls Resend.
    expect(decideOutbound("https://api.resend.com/emails", settings)).toEqual({
      action: "block",
      host: "api.resend.com",
    });
    expect(decideOutbound(`${FAKE}/anything`, settings)).toEqual({ action: "pass" });
    expect(decideOutbound("https://example.com/", settings)).toEqual({ action: "block", host: "example.com" });

    const realFetch = vi.fn<typeof fetch>(() => Promise.resolve(new Response("fake")));
    const wrapped = stubbedFetch(realFetch, () => settings);
    await wrapped("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST" });
    expect(realFetch).toHaveBeenLastCalledWith(`${FAKE}/challenges.cloudflare.com/turnstile/v0/siteverify`, {
      method: "POST",
    });
    await wrapped(new Request("https://api.stripe.com/v1/checkout/sessions", { method: "POST", body: "a=1" }));
    const sent = realFetch.mock.lastCall?.[0] as Request;
    expect(sent.url).toBe(`${FAKE}/api.stripe.com/v1/checkout/sessions`);
    expect(sent.method).toBe("POST");
    await expect(sent.text()).resolves.toBe("a=1");
    await expect(wrapped("https://example.com/")).rejects.toThrow("outbound call to example.com is blocked");
    expect(realFetch).toHaveBeenCalledTimes(2);
  });

  it("on: stands in for the mail Worker by handing each email to the fake", async () => {
    const realFetch = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ ok: true, id: "email_1" })));
    const mail = stubbedMail(realFetch, { appEnv: "local", fakeOrigin: FAKE });
    await expect(mail?.send(EMAIL)).resolves.toEqual({ ok: true, id: "email_1" });
    expect(realFetch).toHaveBeenCalledExactlyOnceWith(`${FAKE}/autoshed-mail/send`, {
      method: "POST",
      body: JSON.stringify(EMAIL),
    });
  });
});
