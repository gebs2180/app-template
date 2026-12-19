import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { pageView, user, waitlist } from "~/db/schema";
import { waitlistCsv } from "~/lib/admin.server";
import { getAuth } from "~/lib/auth.server";
import * as admin from "~/routes/admin";
import * as csv from "~/routes/admin.waitlist-csv";

import { buildAdminSql } from "../../scripts/lib/admin-sql";
import { APP_URL, createAppContext, createSignedInUser, get, post, routeArgs, testEnv, thrownBy } from "./helpers";

// vitest.config.ts lists this address in ADMIN_EMAILS.
const ADMIN = "admin@example.test";
const owner = createSignedInUser(ADMIN, "Owner");

describe("admin access", () => {
  it("tells other signed-in users the pages don't exist, for reads and writes", async () => {
    const other = await createSignedInUser("someone@example.test");
    const { context, app } = createAppContext();
    await app.db.insert(waitlist).values({ id: "keep", email: "keep@example.test", utmSource: "ads" });
    for (const run of [
      () => admin.loader(routeArgs(get("/admin", other.cookie), context)),
      () => admin.action(routeArgs(post("/admin", { intent: "delete", id: "keep" }, other.cookie), context)),
      () => csv.loader(routeArgs(get("/admin/waitlist.csv", other.cookie), context)),
    ]) {
      expect(await thrownBy(run)).toMatchObject({ init: { status: 404 } });
    }
    expect(await app.db.select().from(waitlist).where(eq(waitlist.id, "keep"))).toHaveLength(1);
  });

  it("shows only usage counts while the landing-page stack is off and sign-up isn't by invite", async () => {
    const { cookie } = await owner;
    const { context } = createAppContext(testEnv({ WAITLIST_ENABLED: "false" }));
    const page = await admin.loader(routeArgs(get("/admin", cookie), context));
    expect(page.usage.accounts).toBeGreaterThan(0);
    expect(page.waitlist).toBeNull();
    expect(page.invites).toBeNull();
    expect(await admin.action(routeArgs(post("/admin", { intent: "delete", id: "x" }, cookie), context))).toMatchObject(
      { init: { status: 404 } },
    );
    expect(await thrownBy(() => csv.loader(routeArgs(get("/admin/waitlist.csv", cookie), context)))).toMatchObject({
      init: { status: 404 },
    });
  });

  it("shows the owner views, signups and rows by source", async () => {
    const { cookie } = await owner;
    const { context, app } = createAppContext();
    await app.db.insert(pageView).values([
      { day: "2026-12-05", utmSource: "ads", views: 30 },
      { day: "2026-12-06", utmSource: "ads", views: 20 },
    ]);
    await app.db.insert(waitlist).values({ email: "counted@example.test", utmSource: "direct-note" });
    const result = (await admin.loader(routeArgs(get("/admin", cookie), context))).waitlist;
    expect(result?.stats).toContainEqual({ source: "ads", views: 50, signups: 1 });
    expect(result?.stats).toContainEqual({ source: "direct-note", views: 0, signups: 1 });
    // A source with no rows shows zeros, not another source's counts.
    expect(result?.stats).toContainEqual({ source: "other", views: 0, signups: 0 });
    expect(result?.rows.map((row) => row.email)).toContain("counted@example.test");
  });

  it("turns away a listed address that isn't confirmed", async () => {
    const { cookie } = await owner;
    const { context, app } = createAppContext();
    await app.db.update(user).set({ emailVerified: false }).where(eq(user.email, ADMIN));
    try {
      expect(await thrownBy(() => admin.loader(routeArgs(get("/admin", cookie), context)))).toMatchObject({
        init: { status: 404 },
      });
    } finally {
      await app.db.update(user).set({ emailVerified: true }).where(eq(user.email, ADMIN));
    }
  });

  it("deletes a row only for a form sent from this origin", async () => {
    const { cookie } = await owner;
    const { context, app } = createAppContext();
    await app.db.insert(waitlist).values({ id: "gone", email: "gone@example.test", utmSource: "none" });
    const remaining = () => app.db.select().from(waitlist).where(eq(waitlist.id, "gone"));

    const sibling = new Request(`${APP_URL}/admin`, {
      method: "POST",
      body: new URLSearchParams({ intent: "delete", id: "gone" }),
      headers: { Cookie: cookie, Origin: "https://other.autoshed.app" },
    });
    expect(await admin.action(routeArgs(sibling, context))).toMatchObject({ init: { status: 403 } });
    expect(await remaining()).toHaveLength(1);

    const badForms: Record<string, string>[] = [{ intent: "delete" }, { intent: "purge", id: "gone" }];
    for (const fields of badForms) {
      expect(await admin.action(routeArgs(post("/admin", fields, cookie), context))).toMatchObject({
        init: { status: 400 },
      });
    }
    expect(await remaining()).toHaveLength(1);

    await admin.action(routeArgs(post("/admin", { intent: "delete", id: "gone" }, cookie), context));
    expect(await remaining()).toHaveLength(0);
  });

  it("exports a CSV that spreadsheets won't run", async () => {
    const { cookie } = await owner;
    const { context, app } = createAppContext();
    await app.db
      .insert(waitlist)
      .values({ email: "csv@example.test", name: '=HYPERLINK("x")', answer: "A, B", utmSource: "ads" });
    const response = await csv.loader(routeArgs(get("/admin/waitlist.csv", cookie), context));
    expect(response.headers.get("Content-Disposition")).toContain("waitlist.csv");
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.text();
    expect(body).toContain('"csv@example.test","\'=HYPERLINK(""x"")","A, B"');
  });

  it("quotes and defuses a multi-line answer", () => {
    const row = {
      id: "i",
      email: "a@b.test",
      name: null,
      answer: '-spreadsheet\nper "person"',
      utmSource: "direct-note",
      createdAt: new Date(0),
    };
    expect(waitlistCsv([row])).toContain(`"'-spreadsheet\nper ""person"""`);
  });

  it.each(["+1", "-1", "@x", "  =1", "\t1"])("defuses %j", (value) => {
    const row = {
      id: "i",
      email: "a@b.test",
      name: value,
      answer: null,
      utmSource: "ads",
      createdAt: new Date(0),
    };
    expect(waitlistCsv([row])).toContain(`"'${value}"`);
  });
});

describe("the account scripts/create-admin.ts makes", () => {
  it("can sign in while sign-up is closed, and a rerun replaces its password", async () => {
    const { app } = createAppContext();
    const auth = getAuth(app);
    const { hashPassword } = await import("better-auth/crypto");
    const make = async (password: string) => {
      const sql = buildAdminSql({
        email: " New.Owner@Example.Test ",
        passwordHash: await hashPassword(password),
        now: 1,
      });
      for (const statement of sql.trim().split("\n")) await app.env.DB.prepare(statement).run();
    };
    const signIn = async (password: string) =>
      (await auth.api.signInEmail({ body: { email: "new.owner@example.test", password }, asResponse: true })).status;

    await make("first-password-0000");
    expect(await signIn("first-password-0000")).toBe(200);
    await make("second-password-000");
    expect(await signIn("first-password-0000")).toBe(401);
    expect(await signIn("second-password-000")).toBe(200);
  });
});

describe("the CSV file", () => {
  it("starts with a byte order mark, for Excel", () => {
    expect(waitlistCsv([]).codePointAt(0)).toBe(0xfeff);
  });

  it("has one column per stored field", () => {
    expect(waitlistCsv([]).trim()).toBe('"joined_at_utc","email","name","answer","source"');
  });

  it("writes empty cells for fields left blank", () => {
    const row = {
      id: "i",
      email: "blank@example.test",
      name: null,
      answer: null,
      utmSource: "none",
      createdAt: new Date(0),
    };
    expect(waitlistCsv([row]).split("\r\n")[1]).toBe('"1970-01-01T00:00:00.000Z","blank@example.test","","","none"');
  });
});
