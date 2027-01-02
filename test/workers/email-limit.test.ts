/** How many account emails of one kind an address gets: 3 an hour and 6 a day (app/lib/rate-limit.server.ts). */
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Database } from "~/db/client.server";
import { formRateLimit, user } from "~/db/schema";
import { createAuth } from "~/lib/auth-config.server";
import type { EmailMessage } from "~/lib/email.server";
import { returnEmailTurn, takeEmailTurn } from "~/lib/rate-limit.server";

import { APP_URL, createAppContext } from "./helpers";

const PASSWORD = "a-long-enough-password";
const HOUR = 60 * 60 * 1000;

let networks = 0;

/** One app instance with its mail captured. Every request comes from its own network and browser. */
function setUp({ db: customDb }: { db?: (db: Database) => Database } = {}) {
  const { app } = createAppContext();
  const sent: EmailMessage[] = [];
  const pending: Promise<unknown>[] = [];
  const mail = { down: false };
  const auth = createAuth({
    db: customDb ? customDb(app.db) : app.db,
    config: app.config,
    mailer: {
      send: (message) =>
        mail.down ? Promise.reject(new Error("mail is down")) : Promise.resolve(void sent.push(message)),
    },
    waitUntil: (promise) => void pending.push(promise),
    appName: "Test App",
  });
  async function send(path: string, body?: Record<string, unknown>) {
    const headers = new Headers({ Origin: APP_URL, "CF-Connecting-IP": `198.51.100.${++networks}` });
    if (body) headers.set("Content-Type", "application/json");
    const response = await auth.handler(
      new Request(new URL(path, APP_URL), { method: body ? "POST" : "GET", headers, body: JSON.stringify(body) }),
    );
    await Promise.all(pending);
    return response;
  }
  const mails = (subject: string) => sent.filter((message) => message.subject.startsWith(subject));
  return {
    db: app.db,
    secret: app.config.authSecret,
    mail,
    send,
    signUp: (email: string) => send("/api/auth/sign-up/email", { name: "Pat", email, password: PASSWORD }),
    signIn: (email: string, password = PASSWORD) => send("/api/auth/sign-in/email", { email, password }),
    resend: (email: string) => send("/api/auth/send-verification-email", { email, callbackURL: "/dashboard" }),
    forgot: (email: string) => send("/api/auth/request-password-reset", { email, redirectTo: "/reset-password" }),
    confirmations: () => mails("Confirm your email"),
    resets: () => mails("Reset your"),
  };
}

const answer = async (response: Response) => ({ status: response.status, body: await response.text() });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("account emails to one address", () => {
  it("stop after three confirmation links in an hour, with the same answer", async () => {
    const { signUp, resend, confirmations } = setUp();
    await signUp("resend@example.test");
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await answer(await resend("resend@example.test")));
    expect(confirmations()).toHaveLength(3);
    expect(new Set(answers.map((each) => JSON.stringify(each))).size).toBe(1);
    expect(answers[0]?.status).toBe(200);
  });

  it("count together in every running copy of the app", async () => {
    const first = setUp();
    const second = setUp();
    await first.signUp("copies@example.test");
    await first.resend("copies@example.test");
    await second.resend("copies@example.test");
    await second.resend("copies@example.test");
    expect(first.confirmations().length + second.confirmations().length).toBe(3);
  });

  it("answer a password reset alike with and without an account, past the limit too", async () => {
    const { signUp, forgot, resets } = setUp();
    await signUp("known@example.test");
    for (let i = 0; i < 5; i++) {
      expect(await answer(await forgot("known@example.test"))).toEqual(
        await answer(await forgot("unknown@example.test")),
      );
    }
    expect(resets()).toHaveLength(3);
    expect(resets().every((message) => message.to === "known@example.test")).toBe(true);
  });

  it("leave every link already sent working, and other kinds and addresses alone", async () => {
    const { db, signUp, resend, forgot, send, confirmations, resets } = setUp();
    await signUp("invitee@example.test");
    for (let i = 0; i < 4; i++) await resend("invitee@example.test");
    await forgot("invitee@example.test");
    expect(resets()).toHaveLength(1);
    await signUp("neighbour@example.test");
    expect(confirmations().at(-1)?.to).toBe("neighbour@example.test");

    // The first of the three links, opened without the sign-up cookie: it leads to choosing a password, which confirms.
    const link = new URL(/(http\S+verify-email\S+)/.exec(confirmations()[0]?.text ?? "")?.[1] ?? "");
    const opened = await send(`${link.pathname}${link.search}`);
    const page = new URL(opened.headers.get("Location") ?? "", APP_URL);
    expect(page.pathname).toBe("/reset-password");
    const reset = await send("/api/auth/reset-password", {
      newPassword: `${PASSWORD}-2`,
      token: page.searchParams.get("token"),
    });
    expect(reset.status).toBe(200);
    const row = await db.select().from(user).where(eq(user.email, "invitee@example.test")).get();
    expect(row?.emailVerified).toBe(true);
  });

  it("don't count when they fail to send, so a new link goes out once mail works again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { mail, signUp, resend, confirmations } = setUp();
    mail.down = true;
    await signUp("outage@example.test");
    for (let i = 0; i < 3; i++) await resend("outage@example.test");
    expect(confirmations()).toHaveLength(0);
    mail.down = false;
    await resend("outage@example.test");
    expect(confirmations()).toHaveLength(1);
  });

  it("still go out when the count can't be written", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { signUp, confirmations } = setUp({
      db: (db) =>
        new Proxy(db, {
          get(target, property) {
            if (property === "insert") {
              return (table: Parameters<Database["insert"]>[0]) => {
                if (table === formRateLimit) throw new Error("the database is busy");
                return target.insert(table);
              };
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? (value.bind(target) as unknown) : value;
          },
        }),
    });
    await signUp("uncounted@example.test");
    expect(confirmations()).toHaveLength(1);
    expect(error.mock.calls.map((call) => JSON.stringify(call)).join("\n")).toContain("auth.email.limit_failed");
  });

  it("count the link a sign-in with the password sends on its own", async () => {
    const { signUp, resend, signIn, confirmations } = setUp();
    await signUp("signs-in@example.test");
    for (let i = 0; i < 4; i++) await resend("signs-in@example.test");
    expect(confirmations()).toHaveLength(3);
    await signIn("signs-in@example.test", `${PASSWORD}-wrong`);
    expect(confirmations()).toHaveLength(3);
    for (let i = 0; i < 4; i++) await signIn("signs-in@example.test");
    expect(confirmations()).toHaveLength(6);
  });

  it("are logged by kind when held back, without the address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { signUp, resend } = setUp();
    await signUp("quiet@example.test");
    for (let i = 0; i < 3; i++) await resend("quiet@example.test");
    const lines = warn.mock.calls.map((call) => JSON.stringify(call));
    expect(lines.filter((line) => line.includes("auth.email.limited"))).toHaveLength(1);
    expect(lines.find((line) => line.includes("auth.email.limited"))).toContain("verification");
    expect(lines.join("\n")).not.toContain("quiet@");
  });
});

describe("takeEmailTurn", () => {
  const start = Date.UTC(2027, 0, 4, 12);

  it("allows three an hour and six a day, then starts over", async () => {
    const { db, secret } = setUp();
    const take = (now: number) =>
      takeEmailTurn(db, { secret, kind: "verification", address: "window@example.test", now });
    const four = async (now: number) => [await take(now), await take(now), await take(now), await take(now)];
    expect(await four(start)).toEqual([true, true, true, false]);
    expect(await take(start + HOUR - 1)).toBe(false);
    // Turns refused in the first hour didn't use up the day.
    expect(await four(start + HOUR)).toEqual([true, true, true, false]);
    expect(await take(start + 2 * HOUR)).toBe(false);
    expect(await take(start + 24 * HOUR)).toBe(true);
  });

  it("gives back one turn of the hour and the day, also after refusals", async () => {
    const { db, secret } = setUp();
    const turn = { secret, kind: "verification", address: "returned@example.test" };
    const take = (now: number) => takeEmailTurn(db, { ...turn, now });
    const takeFour = async (now: number) => [await take(now), await take(now), await take(now), await take(now)];
    await returnEmailTurn(db, turn); // Nothing counted yet: nothing happens.
    expect(await takeFour(start)).toEqual([true, true, true, false]);
    expect(await take(start)).toBe(false);
    await returnEmailTurn(db, turn);
    expect([await take(start), await take(start)]).toEqual([true, false]);
    // The day has counted three of its six.
    expect(await takeFour(start + HOUR)).toEqual([true, true, true, false]);
    expect(await take(start + 2 * HOUR)).toBe(false);
    await returnEmailTurn(db, turn);
    expect([await take(start + 2 * HOUR), await take(start + 2 * HOUR)]).toEqual([true, false]);
  });

  it("holds when requests arrive together", async () => {
    const { db, secret } = setUp();
    const turns = await Promise.all(
      Array.from({ length: 12 }, () =>
        takeEmailTurn(db, { secret, kind: "verification", address: "together@example.test", now: start }),
      ),
    );
    expect(turns.filter(Boolean)).toHaveLength(3);
  });

  it("counts one address however it is typed, and stores no address", async () => {
    const { db, secret } = setUp();
    const take = (address: string) => takeEmailTurn(db, { secret, kind: "verification", address, now: start });
    expect([
      await take("typed@example.test"),
      await take("Typed@Example.test"),
      await take(" TYPED@example.test "),
      await take("typed@example.test"),
    ]).toEqual([true, true, true, false]);
    const keys = (await db.select().from(formRateLimit)).map((row) => row.key).join("\n");
    expect(keys).toMatch(/^email-verification:[0-9a-f]{64}:hour$/m);
    expect(keys.toLowerCase()).not.toContain("example");
  });

  it("deletes counters older than a day, in an app without the waitlist too", async () => {
    const { db, secret } = setUp();
    await db.insert(formRateLimit).values({ key: "email-old", count: 3, windowStart: new Date(start - 24 * HOUR - 1) });
    await db.insert(formRateLimit).values({ key: "email-recent", count: 3, windowStart: new Date(start - 23 * HOUR) });
    await takeEmailTurn(db, { secret, kind: "verification", address: "cleanup@example.test", now: start });
    const keys = (await db.select().from(formRateLimit)).map((row) => row.key);
    expect(keys).toContain("email-recent");
    expect(keys).not.toContain("email-old");
  });
});
