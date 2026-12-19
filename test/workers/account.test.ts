/** The account page: export my data (CSV) and delete my account. */
import { eq, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";

import { USER_OWNED_TABLES } from "~/db/owned.server";
import { account as accountTable, note, purchase, session, user, verification, waitlist } from "~/db/schema";
import { getAuth } from "~/lib/auth.server";
import * as account from "~/routes/account";
import * as exportCsv from "~/routes/account.export-csv";

import { APP_URL, createAppContext, createSignedInUser, get, routeArgs } from "./helpers";

async function exportFor(cookie: string): Promise<Response> {
  const { context } = createAppContext();
  return exportCsv.loader(routeArgs(get("/account/export.csv", cookie), context));
}

/** POST /api/auth/delete-user the way the browser sends it: through Better Auth's handler, with an Origin. */
async function deleteUser(cookie: string, body: Record<string, unknown>): Promise<Response> {
  const { app } = createAppContext();
  return getAuth(app).handler(
    new Request(`${APP_URL}/api/auth/delete-user`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_URL },
      body: JSON.stringify(body),
    }),
  );
}

async function userExists(id: string): Promise<boolean> {
  const { app } = createAppContext();
  return (await app.db.select({ id: user.id }).from(user).where(eq(user.id, id)).get()) !== undefined;
}

describe("account page", () => {
  it("shows the signed-in user's own details", async () => {
    const alice = await createSignedInUser("account-page@example.test", "Alice");
    const { context } = createAppContext();
    const data = await account.loader(routeArgs(get("/account", alice.cookie), context));
    expect(data.user).toMatchObject({ name: "Alice", email: "account-page@example.test" });
  });
});

describe("export my data", () => {
  it("holds the user's account, sessions and owned rows, and nobody else's", async () => {
    const alice = await createSignedInUser("export-alice@example.test", "Alice");
    const bob = await createSignedInUser("export-bob@example.test", "Bob");
    const { app } = createAppContext();
    await app.db.insert(note).values([
      { userId: alice.id, body: "Alice's export note" },
      { userId: alice.id, body: '=HYPERLINK("https://evil.example")' },
      { userId: bob.id, body: "Bob's private note" },
    ]);
    await app.db.insert(purchase).values({ id: "cs_test_export_alice", userId: alice.id, productId: "example" });
    await app.db.insert(purchase).values({ id: "cs_test_export_bob", userId: bob.id, productId: "example" });

    const response = await exportFor(alice.cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="my-data-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const csv = await response.text();

    expect(csv).toContain('"export-alice@example.test"');
    expect(csv).toContain("Alice's export note");
    expect(csv).toContain("cs_test_export_alice");
    // Formula defused, as in the waitlist export.
    expect(csv).toContain(`"'=HYPERLINK(""https://evil.example"")"`);
    expect(csv).not.toContain("export-bob@example.test");
    expect(csv).not.toContain("Bob's private note");
    expect(csv).not.toContain("cs_test_export_bob");
    expect(csv).not.toContain(bob.id);

    // A section for the account, the sessions and every user-owned table.
    const sections = [
      "account",
      "sessions",
      "sign_in_methods",
      ...Object.values(USER_OWNED_TABLES).map((table) => getTableName(table)),
    ];
    for (const name of sections) expect(csv).toMatch(new RegExp(`(^|\\r\\n)"${name}"\\r\\n`));

    // Never the session token or a password hash.
    const tokens = await app.db.select({ token: session.token }).from(session).where(eq(session.userId, alice.id));
    expect(tokens.length).toBeGreaterThan(0);
    for (const { token } of tokens) expect(csv).not.toContain(token);
    expect(csv).not.toMatch(/"token"|"password"|"access_token"|"refresh_token"|"id_token"/);
    const hashes = await app.db.select({ hash: accountTable.password }).from(accountTable);
    for (const { hash } of hashes) if (hash) expect(csv).not.toContain(hash);
  });
});

describe("delete my account", () => {
  it("removes or unlinks every user-owned row when the user goes", () => {
    for (const table of Object.values(USER_OWNED_TABLES)) {
      const key = getTableConfig(table).foreignKeys.find((fk) => fk.reference().foreignTable === user);
      expect(["cascade", "set null"], getTableName(table)).toContain(key?.onDelete);
    }
  });

  it("needs the password, even on a fresh session", async () => {
    const alice = await createSignedInUser("delete-nopass@example.test");
    const response = await deleteUser(alice.cookie, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "PASSWORD_REQUIRED" });
    expect(await userExists(alice.id)).toBe(true);
  });

  it("refuses a wrong password", async () => {
    const alice = await createSignedInUser("delete-wrong@example.test");
    const response = await deleteUser(alice.cookie, { password: "not-the-right-password" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_PASSWORD" });
    expect(await userExists(alice.id)).toBe(true);
  });

  it("refuses a request from another site", async () => {
    const alice = await createSignedInUser("delete-origin@example.test");
    const { app } = createAppContext();
    const response = await getAuth(app).handler(
      new Request(`${APP_URL}/api/auth/delete-user`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: alice.cookie, Origin: "https://evil.example" },
        body: JSON.stringify({ password: alice.password }),
      }),
    );
    expect(response.status).toBe(403);
    expect(await userExists(alice.id)).toBe(true);
  });

  it("deletes the account and everything that refers to it, and nobody else's", async () => {
    const alice = await createSignedInUser("delete-alice@example.test");
    const bob = await createSignedInUser("delete-bob@example.test");
    const { app } = createAppContext();
    await app.db.insert(note).values([
      { userId: alice.id, body: "Alice's note" },
      { userId: bob.id, body: "Bob's note" },
    ]);
    await app.db.insert(purchase).values({ id: "cs_test_delete_alice", userId: alice.id, productId: "example" });
    await app.db.insert(waitlist).values([
      { email: "delete-alice@example.test", utmSource: "none" },
      { email: "delete-bob@example.test", utmSource: "none" },
    ]);
    await app.db.insert(verification).values({
      id: crypto.randomUUID(),
      identifier: `reset-password:${crypto.randomUUID()}`,
      value: alice.id,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const response = await deleteUser(alice.cookie, { password: alice.password });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, message: "User deleted" });

    expect(await userExists(alice.id)).toBe(false);
    expect(await app.db.select().from(session).where(eq(session.userId, alice.id))).toEqual([]);
    expect(await app.db.select().from(note).where(eq(note.userId, alice.id))).toEqual([]);
    expect(await app.db.select().from(verification).where(eq(verification.value, alice.id))).toEqual([]);
    expect(await app.db.select().from(waitlist).where(eq(waitlist.email, "delete-alice@example.test"))).toEqual([]);
    // The payment record stays, anonymous: Stripe holds the payment itself.
    const kept = await app.db.select().from(purchase).where(eq(purchase.id, "cs_test_delete_alice")).get();
    expect(kept?.userId).toBeNull();

    // Bob's rows are untouched.
    expect(await userExists(bob.id)).toBe(true);
    expect(await app.db.select().from(note).where(eq(note.userId, bob.id))).toHaveLength(1);
    expect(await app.db.select().from(waitlist).where(eq(waitlist.email, "delete-bob@example.test"))).toHaveLength(1);

    // The old session no longer opens the account page.
    const { context } = createAppContext();
    await expect(account.loader(routeArgs(get("/account", alice.cookie), context))).rejects.toBeInstanceOf(Response);
  });
});
