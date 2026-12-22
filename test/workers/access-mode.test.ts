/** ACCESS_MODE: who may create an account ("open", "invite" or "closed"), invite codes, and the welcome email. */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { invite, user } from "~/db/schema";
import { createAuth } from "~/lib/auth-config.server";
import { parseConfig } from "~/lib/config.server";
import type { EmailMessage } from "~/lib/email.server";
import { claimInvite, createInvite, inviteLink, isInviteUsable, revokeInvite } from "~/lib/invites.server";
import * as admin from "~/routes/admin";
import * as signUp from "~/routes/sign-up";

import { APP_URL, createAppContext, createSignedInUser, get, post, routeArgs, testEnv, thrownBy } from "./helpers";

const inviteEnv = (overrides: Record<string, unknown> = {}) =>
  testEnv({ ACCESS_MODE: "invite", WAITLIST_ENABLED: "false", ...overrides });

/** Better Auth for an environment, with its mail captured and its background work awaitable. */
function authFor(env: Env) {
  const { app } = createAppContext(env);
  const sent: EmailMessage[] = [];
  const pending: Promise<unknown>[] = [];
  const auth = createAuth({
    db: app.db,
    config: app.config,
    mailer: { send: (message) => Promise.resolve(void sent.push(message)) },
    waitUntil: (promise) => void pending.push(promise),
    appName: "Test App",
  });
  return { auth, app, sent, settle: () => Promise.all(pending) };
}

let networks = 0;
/** A different network per request, unless one is given: sign-up is rate limited per network. */
const newNetwork = () => `198.51.100.${(++networks % 250) + 1}`;

function signUpRequest(email: string, extra: Record<string, unknown> = {}, ip = newNetwork()) {
  return new Request(`${APP_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: APP_URL, "CF-Connecting-IP": ip },
    body: JSON.stringify({ name: "Invitee", email, password: `long-enough-password-${email}`, ...extra }),
  });
}

/** The cookies a response set, as the same browser sends them back. */
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0])
    .join("; ");

async function userCount(email: string): Promise<number> {
  const { app } = createAppContext();
  return (await app.db.select({ id: user.id }).from(user).where(eq(user.email, email))).length;
}

async function usesOf(id: string): Promise<number | undefined> {
  const { app } = createAppContext();
  return (await app.db.select({ uses: invite.uses }).from(invite).where(eq(invite.id, id)).get())?.uses;
}

const newInvite = async (maxUses = 1, days = 30) => {
  const { app } = createAppContext();
  return createInvite(app.db, { label: "Test invite", maxUses, days });
};

describe("ACCESS_MODE configuration", () => {
  const local = {
    APP_ENV: "local",
    APP_URL,
    EMAIL_FROM: "App <noreply@autoshed.app>",
    BETTER_AUTH_SECRET: "a".repeat(32),
  };
  const deployed = {
    ...local,
    APP_ENV: "preview",
    APP_URL: "https://app.example.test",
    STRIPE_SECRET_KEY: ["sk", "test", "x"].join("_"),
    STRIPE_WEBHOOK_SECRET: "whsec_x",
    MAIL: { send: () => Promise.resolve({ ok: true, id: undefined }) },
    WAITLIST_ENABLED: "false",
  };

  it('is "open" by default, as before', () => {
    expect(parseConfig(local).features.access).toBe("open");
  });

  it("refuses anything but open, invite or closed", () => {
    expect(() => parseConfig({ ...local, ACCESS_MODE: "public" })).toThrow(/ACCESS_MODE/);
  });

  it("refuses the old PUBLIC_SIGNUP switch, so two switches can't disagree", () => {
    expect(() => parseConfig({ ...local, PUBLIC_SIGNUP: "true" })).toThrow(/PUBLIC_SIGNUP was replaced by ACCESS_MODE/);
  });

  it("needs ADMIN_EMAILS deployed for invites, but not Turnstile with the waitlist off", () => {
    expect(() => parseConfig({ ...deployed, ACCESS_MODE: "invite" })).toThrow(/ADMIN_EMAILS is required/);
    const config = parseConfig({ ...deployed, ACCESS_MODE: "invite", ADMIN_EMAILS: "owner@example.test" });
    expect(config.adminEmails).toEqual(["owner@example.test"]);
    expect(config.turnstile).toBeUndefined();
    // Open or closed with the waitlist off: the owner has nothing to do in /admin, so ADMIN_EMAILS may stay empty.
    expect(parseConfig({ ...deployed, ACCESS_MODE: "open" }).adminEmails).toEqual([]);
  });
});

describe('ACCESS_MODE "open"', () => {
  it("signs anyone up without a code", async () => {
    const { auth } = authFor(testEnv());
    expect((await auth.handler(signUpRequest("open-mode@example.test"))).status).toBe(200);
    expect(await userCount("open-mode@example.test")).toBe(1);
    const { context } = createAppContext();
    expect((await signUp.loader(routeArgs(get("/sign-up?invite=whatever"), context))).invite).toBeNull();
  });
});

describe('ACCESS_MODE "closed"', () => {
  it("refuses sign-up at the page and at the API, even with a valid code", async () => {
    const { code } = await newInvite();
    const { context } = createAppContext(testEnv({ ACCESS_MODE: "closed" }));
    expect(await thrownBy(() => signUp.loader(routeArgs(get(`/sign-up?invite=${code}`), context)))).toMatchObject({
      init: { status: 404 },
    });
    const { auth } = authFor(testEnv({ ACCESS_MODE: "closed" }));
    const response = await auth.handler(signUpRequest("closed-mode@example.test", { inviteCode: code }));
    expect(response.status).toBe(400);
    expect(await userCount("closed-mode@example.test")).toBe(0);
  });
});

describe('ACCESS_MODE "invite"', () => {
  it("fills the code in from the invite link, and ignores junk", async () => {
    const { code } = await newInvite();
    const { context } = createAppContext(inviteEnv());
    const link = new URL(inviteLink(APP_URL, code));
    expect((await signUp.loader(routeArgs(get(`${link.pathname}${link.search}`), context))).invite).toBe(code);
    expect((await signUp.loader(routeArgs(get("/sign-up?invite=<script>"), context))).invite).toBe("");
    expect((await signUp.loader(routeArgs(get("/sign-up"), context))).invite).toBe("");
  });

  it("refuses sign-up without a code, or with a wrong one", async () => {
    const { auth } = authFor(inviteEnv());
    for (const extra of [{}, { inviteCode: "" }, { inviteCode: "a".repeat(26) }, { inviteCode: 42 }]) {
      const response = await auth.handler(signUpRequest("no-code@example.test", extra));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVITE_INVALID" });
    }
    expect(await userCount("no-code@example.test")).toBe(0);
  });

  it("signs up with a valid code and uses it up", async () => {
    const { id, code } = await newInvite(1);
    const { auth } = authFor(inviteEnv());
    // Codes are read case-insensitively, with spaces around them trimmed.
    const response = await auth.handler(
      signUpRequest("invited@example.test", { inviteCode: ` ${code.toUpperCase()} ` }),
    );
    expect(response.status).toBe(200);
    expect(await userCount("invited@example.test")).toBe(1);
    expect(await usesOf(id)).toBe(1);

    const again = await auth.handler(signUpRequest("second@example.test", { inviteCode: code }));
    expect(again.status).toBe(400);
    expect(await userCount("second@example.test")).toBe(0);
  });

  it("lets a multi-use code create as many accounts as it allows, and no more", async () => {
    const { id, code } = await newInvite(2);
    const { auth } = authFor(inviteEnv());
    for (const email of ["multi-1@example.test", "multi-2@example.test"]) {
      expect((await auth.handler(signUpRequest(email, { inviteCode: code }))).status).toBe(200);
    }
    expect((await auth.handler(signUpRequest("multi-3@example.test", { inviteCode: code }))).status).toBe(400);
    expect(await usesOf(id)).toBe(2);
  });

  it("gives a code's last use to one of two racing sign-ups", async () => {
    const { id, code } = await newInvite(1);
    const { auth } = authFor(inviteEnv());
    const statuses = await Promise.all(
      ["race-1@example.test", "race-2@example.test"].map(
        async (email) => (await auth.handler(signUpRequest(email, { inviteCode: code }))).status,
      ),
    );
    expect(statuses.sort()).toEqual([200, 400]);
    expect((await userCount("race-1@example.test")) + (await userCount("race-2@example.test"))).toBe(1);
    expect(await usesOf(id)).toBe(1);
  });

  it("answers a bad code the same whether or not the address has an account, and spends no use on one that has", async () => {
    await createSignedInUser("already-here@example.test");
    const { auth } = authFor(inviteEnv());
    const bad = await auth.handler(signUpRequest("already-here@example.test", { inviteCode: "b".repeat(26) }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "INVITE_INVALID" });

    const { id, code } = await newInvite(1);
    const existing = await auth.handler(signUpRequest("already-here@example.test", { inviteCode: code }));
    expect(existing.status).toBe(200);
    expect(await usesOf(id)).toBe(0);
  });

  it("limits guesses: sign-up attempts are rate limited per network", async () => {
    const { auth } = authFor(inviteEnv());
    const ip = "203.0.113.77";
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 7; attempt++) {
      const guess = { inviteCode: String(attempt).repeat(26).slice(0, 26) };
      statuses.push((await auth.handler(signUpRequest(`guess-${attempt}@example.test`, guess, ip))).status);
    }
    expect(statuses.slice(0, 5).every((status) => status === 400)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  it("refuses an expired or revoked code", async () => {
    const { app } = createAppContext();
    const now = Date.now();
    const expired = await createInvite(app.db, { label: "Old", maxUses: 5, days: 1 }, now - 2 * 24 * 60 * 60 * 1000);
    const revoked = await createInvite(app.db, { label: "Revoked", maxUses: 5, days: 30 });
    await revokeInvite(app.db, revoked.id);
    for (const { code } of [expired, revoked]) {
      expect(await isInviteUsable(app.db, code)).toBe(false);
      expect(await claimInvite(app.db, code)).toBe(false);
    }
    const { auth } = authFor(inviteEnv());
    const response = await auth.handler(signUpRequest("late@example.test", { inviteCode: revoked.code }));
    expect(response.status).toBe(400);
  });

  it("stores only a hash of the code", async () => {
    const { id, code } = await newInvite();
    const { app } = createAppContext();
    const row = await app.db.select().from(invite).where(eq(invite.id, id)).get();
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row?.hint).toBe(code.slice(0, 4));
  });
});

describe("invites in /admin", () => {
  // vitest.config.ts lists this address in ADMIN_EMAILS.
  const owner = createSignedInUser("admin@example.test", "Owner");

  it("let the owner make, list and revoke invites while sign-up is by invite, with the waitlist off", async () => {
    const { cookie } = await owner;
    const { context } = createAppContext(inviteEnv());
    const made = await admin.action(
      routeArgs(
        post("/admin", { intent: "create-invite", label: "Replies", maxUses: "3", days: "14" }, cookie),
        context,
      ),
    );
    expect(made).toMatchObject({ intent: "create-invite", error: null, label: "Replies" });
    const link = (made as { link: string }).link;
    expect(link).toMatch(new RegExp(`^${APP_URL}/sign-up\\?invite=[a-z2-9]{26}$`));

    const page = await admin.loader(routeArgs(get("/admin", cookie), context));
    expect(page.waitlist).toBeNull();
    const row = page.invites?.find((item) => item.label === "Replies");
    expect(row).toMatchObject({
      uses: 0,
      maxUses: 3,
      status: "active",
      hint: new URL(link).searchParams.get("invite")?.slice(0, 4),
    });

    await admin.action(routeArgs(post("/admin", { intent: "revoke-invite", id: row?.id ?? "" }, cookie), context));
    const after = await admin.loader(routeArgs(get("/admin", cookie), context));
    expect(after.invites?.find((item) => item.id === row?.id)?.status).toBe("revoked");
  });

  it("validate the form", async () => {
    const { cookie } = await owner;
    const { context } = createAppContext(inviteEnv());
    for (const fields of [
      { label: "", maxUses: "1", days: "30" },
      { label: "x", maxUses: "0", days: "30" },
      { label: "x", maxUses: "101", days: "30" },
      { label: "x", maxUses: "1", days: "91" },
      { label: "x".repeat(61), maxUses: "1", days: "30" },
      { label: "x", maxUses: "1.5", days: "30" },
    ]) {
      const result = await admin.action(
        routeArgs(post("/admin", { intent: "create-invite", ...fields }, cookie), context),
      );
      expect(result).toMatchObject({ init: { status: 400 } });
    }
  });

  it("aren't there unless sign-up is by invite", async () => {
    const { cookie } = await owner;
    const { context } = createAppContext(testEnv());
    const result = await admin.action(
      routeArgs(post("/admin", { intent: "create-invite", label: "x", maxUses: "1", days: "1" }, cookie), context),
    );
    expect(result).toMatchObject({ init: { status: 404 } });
    expect((await admin.loader(routeArgs(get("/admin", cookie), context))).invites).toBeNull();
  });

  it("are the owner's only", async () => {
    const other = await createSignedInUser("not-the-owner@example.test");
    const { context } = createAppContext(inviteEnv());
    for (const run of [
      () => admin.loader(routeArgs(get("/admin", other.cookie), context)),
      () =>
        admin.action(
          routeArgs(
            post("/admin", { intent: "create-invite", label: "x", maxUses: "1", days: "1" }, other.cookie),
            context,
          ),
        ),
    ]) {
      expect(await thrownBy(run)).toMatchObject({ init: { status: 404 } });
    }
  });
});

describe("welcome email", () => {
  it("goes out once, after the address is confirmed", async () => {
    const { code } = await newInvite();
    const { auth, sent, settle } = authFor(inviteEnv({ SUPPORT_EMAIL: "support@example.test" }));
    const signedUp = await auth.handler(signUpRequest("welcome@example.test", { inviteCode: code }));
    expect(signedUp.status).toBe(200);
    await settle();
    expect(sent.map((message) => message.subject)).toEqual(["Confirm your email for Test App"]);
    const link = /(http\S+verify-email\S+)/.exec(sent[0]?.text ?? "")?.[1];
    expect(link).toBeDefined();

    const verifyUrl = new URL(link ?? "");
    const verify = () => auth.handler(get(`${verifyUrl.pathname}${verifyUrl.search}`, cookiesOf(signedUp)));
    expect([200, 302]).toContain((await verify()).status);
    await settle();
    expect(sent.map((message) => message.subject)).toEqual(["Confirm your email for Test App", "Welcome to Test App"]);
    const welcome = sent[1];
    expect(welcome?.to).toBe("welcome@example.test");
    expect(welcome?.text).toContain(`${APP_URL}/dashboard`);
    expect(welcome?.text).toContain("Reply to this email");

    // Opening the link again sends nothing more.
    await verify();
    await settle();
    expect(sent).toHaveLength(2);
  });

  it("doesn't offer replies when nobody reads them", async () => {
    const { auth, sent, settle } = authFor(testEnv({ SUPPORT_EMAIL: "" }));
    const signedUp = await auth.handler(signUpRequest("welcome-noreply@example.test"));
    await settle();
    const verifyUrl = new URL(/(http\S+verify-email\S+)/.exec(sent[0]?.text ?? "")?.[1] ?? "");
    await auth.handler(get(`${verifyUrl.pathname}${verifyUrl.search}`, cookiesOf(signedUp)));
    await settle();
    expect(sent[1]?.subject).toBe("Welcome to Test App");
    expect(sent[1]?.text).not.toContain("Reply to this email");
  });
});
