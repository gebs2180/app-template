/**
 * The minimum password length is 15 (NIST SP 800-63B rev. 4, password as the only factor) and the maximum 128,
 * on sign-up and on password reset, and the forms show the same limits.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { user } from "~/db/schema";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "~/lib/auth-config.server";
import { getAuth } from "~/lib/auth.server";
import * as resetPassword from "~/routes/reset-password";
import * as signUp from "~/routes/sign-up";

import { createAppContext, get, routeArgs } from "./helpers";

const ofLength = (length: number) => "p".repeat(length);

async function signUpWith(email: string, password: string): Promise<Response> {
  const { app } = createAppContext();
  return getAuth(app).api.signUpEmail({ body: { name: "Pat", email, password }, asResponse: true });
}

/** A reset token for the user, as Better Auth stores one when it emails a reset link. */
async function resetTokenFor(email: string): Promise<string> {
  const { app } = createAppContext();
  const row = await app.db.select({ id: user.id }).from(user).where(eq(user.email, email)).get();
  if (!row) throw new Error("User was not created");
  const token = `test-token-${crypto.randomUUID()}`;
  const { internalAdapter } = await getAuth(app).$context;
  await internalAdapter.createVerificationValue({
    identifier: `reset-password:${token}`,
    value: row.id,
    expiresAt: new Date(Date.now() + 60_000),
  });
  return token;
}

async function resetWith(token: string, newPassword: string): Promise<Response> {
  const { app } = createAppContext();
  return getAuth(app).api.resetPassword({ body: { token, newPassword }, asResponse: true });
}

describe("password length", () => {
  it("is 15 to 128 characters", () => {
    expect(MIN_PASSWORD_LENGTH).toBe(15);
    expect(MAX_PASSWORD_LENGTH).toBe(128);
  });

  it("sign-up refuses 14 characters and accepts 15", async () => {
    const short = await signUpWith("short@example.test", ofLength(14));
    expect(short.status).toBe(400);
    expect(await short.json()).toMatchObject({ code: "PASSWORD_TOO_SHORT" });

    const ok = await signUpWith("fifteen@example.test", ofLength(15));
    expect(ok.status).toBe(200);
  });

  it("sign-up refuses more than 128 characters", async () => {
    const long = await signUpWith("long@example.test", ofLength(129));
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ code: "PASSWORD_TOO_LONG" });
  });

  it("reset refuses 14 characters and accepts 15", async () => {
    const email = "reset@example.test";
    expect((await signUpWith(email, `test-password-${crypto.randomUUID()}`)).status).toBe(200);
    const token = await resetTokenFor(email);

    const short = await resetWith(token, ofLength(14));
    expect(short.status).toBe(400);
    expect(await short.json()).toMatchObject({ code: "PASSWORD_TOO_SHORT" });

    // The refused attempt didn't use up the token.
    const ok = await resetWith(token, ofLength(15));
    expect(ok.status).toBe(200);
  });

  it("the sign-up and reset forms show the same limits", async () => {
    const { context } = createAppContext();
    const signUpData = await signUp.loader(routeArgs(get("/sign-up"), context));
    expect(signUpData).toMatchObject({ minPasswordLength: 15, maxPasswordLength: 128 });

    const resetData = resetPassword.loader(routeArgs(get("/reset-password?token=abc"), context));
    expect(resetData).toMatchObject({ token: "abc", minPasswordLength: 15, maxPasswordLength: 128 });
  });
});
