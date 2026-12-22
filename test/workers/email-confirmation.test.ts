/** Confirming an address: which browser may, whose password the account keeps, and the addresses sign-up refuses. */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { invite, user } from "~/db/schema";
import { createAuth } from "~/lib/auth-config.server";
import type { EmailMessage } from "~/lib/email.server";
import { createInvite } from "~/lib/invites.server";
import { verifyEmailCallbackURL } from "~/lib/redirects";
import * as resetPassword from "~/routes/reset-password";

import { APP_URL, createAppContext, get, routeArgs, testEnv } from "./helpers";

const FIRST = "first-password-typed-at-sign-up";
const OWN = "password-chosen-by-the-mail-reader";

let networks = 0;

/** One app with its mail captured. `browser()` is a client that keeps its own cookies. */
function setUp(env: Env = testEnv()) {
  const { app, context } = createAppContext(env);
  const sent: EmailMessage[] = [];
  const pending: Promise<unknown>[] = [];
  const auth = createAuth({
    db: app.db,
    config: app.config,
    mailer: { send: (message) => Promise.resolve(void sent.push(message)) },
    waitUntil: (promise) => void pending.push(promise),
    appName: "Test App",
  });

  function browser() {
    const jar = new Map<string, string>();
    // A different network per browser: sign-up is rate limited per network.
    const ip = `192.0.2.${++networks}`;
    async function send(path: string, body?: Record<string, unknown>) {
      const headers = new Headers({ Origin: APP_URL, "CF-Connecting-IP": ip });
      if (jar.size) headers.set("Cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
      if (body) headers.set("Content-Type", "application/json");
      const response = await auth.handler(
        new Request(new URL(path, APP_URL), { method: body ? "POST" : "GET", headers, body: JSON.stringify(body) }),
      );
      for (const header of response.headers.getSetCookie()) {
        const [pair = ""] = header.split(";");
        jar.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
      }
      await Promise.all(pending);
      return response;
    }
    return {
      send,
      signUp: (email: string, password: string, extra: Record<string, unknown> = {}) =>
        send("/api/auth/sign-up/email", { name: "Pat", email, password, ...extra }),
      signIn: async (email: string, password: string) =>
        (await send("/api/auth/sign-in/email", { email, password })).status,
      signedInAs: async () => {
        const session: unknown = await (await send("/api/auth/get-session")).json();
        return (session as { user: { email: string } } | null)?.user.email ?? null;
      },
    };
  }

  /** The path of the newest emailed confirmation link. */
  function lastLink(): string {
    const text = sent.findLast((message) => message.subject.startsWith("Confirm your email"))?.text ?? "";
    const url = new URL(/(http\S+verify-email\S+)/.exec(text)?.[1] ?? "");
    return `${url.pathname}${url.search}`;
  }

  const row = (email: string) => app.db.select().from(user).where(eq(user.email, email)).get();
  const welcomes = () => sent.filter((message) => message.subject.startsWith("Welcome")).length;
  return { app, context, browser, sent, lastLink, row, welcomes };
}

/** Where a response redirects, as a URL. */
function target(response: Response): URL {
  expect(response.status).toBe(302);
  return new URL(response.headers.get("Location") ?? "", APP_URL);
}

describe("the emailed confirmation link", () => {
  it("confirms and signs in, in the browser that signed up", async () => {
    const { browser, lastLink, row, welcomes } = setUp();
    const pat = browser();
    await pat.signUp("same-browser@example.test", FIRST, { callbackURL: verifyEmailCallbackURL("/account") });
    expect(target(await pat.send(lastLink())).pathname).toBe("/verify-email");
    expect(await pat.signedInAs()).toBe("same-browser@example.test");
    expect((await row("same-browser@example.test"))?.emailVerified).toBe(true);
    expect(welcomes()).toBe(1);
  });

  it("changes nothing when another browser, or a mail scanner, only opens it", async () => {
    const { browser, lastLink, row, welcomes } = setUp();
    const pat = browser();
    await pat.signUp("scanned@example.test", FIRST);
    const scanner = browser();
    expect(target(await scanner.send(lastLink())).pathname).toBe("/reset-password");
    expect(await scanner.signedInAs()).toBeNull();
    expect((await row("scanned@example.test"))?.emailVerified).toBe(false);
    expect(welcomes()).toBe(0);
    // It still works for the browser that signed up.
    await pat.send(lastLink());
    expect(await pat.signedInAs()).toBe("scanned@example.test");
  });

  it.each(["open", "invite"])("leaves the account to the person who reads the mail (ACCESS_MODE %s)", async (mode) => {
    const { app, context, browser, lastLink, row, welcomes } = setUp(
      testEnv({ ACCESS_MODE: mode, WAITLIST_ENABLED: "false" }),
    );
    const email = `owner-${mode}@example.test`;
    const { code } = await createInvite(app.db, { label: "Test", maxUses: 5, days: 30 });
    const someone = browser();
    const owner = browser();
    expect((await someone.signUp(email, FIRST, { inviteCode: code })).status).toBe(200);

    // The owner signs up too: same answer, no second account. They ask for the link again and open it.
    expect((await owner.signUp(email, OWN, { inviteCode: code })).status).toBe(200);
    const callbackURL = verifyEmailCallbackURL("/checkout/success?x=1");
    await owner.send("/api/auth/send-verification-email", { email, callbackURL });
    const page = target(await owner.send(lastLink()));
    expect(page.origin).toBe(APP_URL);
    expect(page.pathname).toBe("/reset-password");
    expect(await owner.signedInAs()).toBeNull();
    expect((await row(email))?.emailVerified).toBe(false);

    const data = resetPassword.loader(routeArgs(get(`${page.pathname}${page.search}`), context));
    expect(data).toMatchObject({ confirming: true, redirectTo: "/checkout/success?x=1" });
    const reset = await owner.send("/api/auth/reset-password", { newPassword: OWN, token: data.token });
    expect(reset.status).toBe(200);
    expect((await row(email))?.emailVerified).toBe(true);
    expect(welcomes()).toBe(1);

    expect(await someone.signIn(email, FIRST)).toBe(401);
    expect(await someone.signedInAs()).toBeNull();
    expect(await owner.signIn(email, OWN)).toBe(200);
  });

  it("isn't fooled by a sign-up cookie that was changed, or is for another account", async () => {
    const { browser, lastLink, row } = setUp();
    await browser().signUp("target@example.test", FIRST);
    const link = lastLink();
    const other = browser();
    const response = await other.signUp("another@example.test", FIRST);
    expect(target(await other.send(link)).pathname).toBe("/reset-password");

    const [cookie = ""] = (response.headers.getSetCookie()[0] ?? "").split(";");
    const [name = "", value = ""] = cookie.split("=");
    const { app } = createAppContext();
    const forged = createAuth({
      db: app.db,
      config: app.config,
      mailer: { send: () => Promise.resolve() },
      waitUntil: () => undefined,
      appName: "Test App",
    });
    const id = (await row("target@example.test"))?.id ?? "";
    const signature = decodeURIComponent(value).split(".").at(-1) ?? "";
    const opened = await forged.handler(
      new Request(new URL(link, APP_URL), {
        headers: { Cookie: `${name}=${encodeURIComponent(`${id}.${signature}`)}`, "CF-Connecting-IP": "192.0.2.250" },
      }),
    );
    expect(target(opened).pathname).toBe("/reset-password");
  });

  it("sets an HttpOnly cookie for a new address and a taken one alike", async () => {
    const { browser } = setUp();
    const cookieOf = (response: Response) =>
      response.headers.getSetCookie().map((header) => header.replace(/=[^;]*/, "").toLowerCase());
    const first = cookieOf(await browser().signUp("alike@example.test", FIRST));
    const again = cookieOf(await browser().signUp("alike@example.test", FIRST));
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("httponly");
    expect(first[0]).toContain("samesite=lax");
    expect(again).toEqual(first);
  });

  it("never leaves the site, whatever callbackURL says", async () => {
    const { browser, lastLink } = setUp();
    await browser().signUp("callback@example.test", FIRST);
    const link = new URL(lastLink(), APP_URL);
    link.searchParams.set("callbackURL", "https://evil.example/verify-email?redirectTo=//evil.example");
    const page = target(await browser().send(`${link.pathname}${link.search}`));
    expect(page.origin).toBe(APP_URL);
    expect(page.searchParams.has("redirectTo")).toBe(false);
  });

  it("goes the usual way when it is invalid or already used", async () => {
    const { browser, lastLink, welcomes } = setUp();
    const pat = browser();
    await pat.signUp("used@example.test", FIRST, { callbackURL: "/verify-email" });
    const link = lastLink();
    await pat.send(link);
    const again = target(await browser().send(link));
    expect(again.pathname).toBe("/verify-email");
    expect(again.search).toBe("");
    const bad = target(await browser().send("/api/auth/verify-email?token=junk&callbackURL=%2Fverify-email"));
    expect(bad.pathname).toBe("/verify-email");
    expect(bad.searchParams.has("error")).toBe(true);
    expect(welcomes()).toBe(1);
  });
});

describe("a password reset", () => {
  it("confirms an address that wasn't, and welcomes it once", async () => {
    const { browser, sent, row, welcomes } = setUp();
    const email = "reset-first@example.test";
    await browser().signUp(email, FIRST);
    const owner = browser();
    for (const password of [OWN, `${OWN}-2`]) {
      await owner.send("/api/auth/request-password-reset", { email, redirectTo: "/reset-password" });
      const token = /reset-password\/([^?\s]+)/.exec(sent.at(-1)?.text ?? "")?.[1];
      expect((await owner.send("/api/auth/reset-password", { newPassword: password, token })).status).toBe(200);
      expect(await owner.signIn(email, password)).toBe(200);
    }
    expect((await row(email))?.emailVerified).toBe(true);
    expect(welcomes()).toBe(1);
  });
});

describe("sign-up with an address in ADMIN_EMAILS", () => {
  // vitest.config.ts lists admin@example.test.
  it.each(["open", "invite"])("makes no account, and answers as for a taken address (ACCESS_MODE %s)", async (mode) => {
    const { app, browser, sent, row } = setUp(testEnv({ ACCESS_MODE: mode, WAITLIST_ENABLED: "false" }));
    const { id, code } = await createInvite(app.db, { label: "Test", maxUses: 5, days: 30 });
    const taken = `taken-${mode}@example.test`;
    await browser().signUp(taken, FIRST, { inviteCode: code });
    const mails = sent.length;

    const shape = async (email: string) => {
      const response = await browser().signUp(email, FIRST, { inviteCode: code });
      const body: { user: Record<string, unknown> } = await response.json();
      return {
        status: response.status,
        fields: Object.keys(body.user),
        idLength: String(body.user.id).length,
        rest: { ...body, user: { ...body.user, id: "", email: "", createdAt: "", updatedAt: "" } },
        cookies: response.headers.getSetCookie().map((header) => header.replace(/=[^;]*/, "")),
      };
    };
    const answer = await shape("Admin@Example.test");
    expect(answer).toEqual(await shape(taken));
    expect(answer.status).toBe(200);
    expect(await row("admin@example.test")).toBeUndefined();
    expect(sent).toHaveLength(mails);
    const uses = await app.db.select({ uses: invite.uses }).from(invite).where(eq(invite.id, id)).get();
    expect(uses?.uses).toBe(mode === "invite" ? 1 : 0);
  });
});
