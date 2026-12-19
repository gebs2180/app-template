import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { RouterContextProvider } from "react-router";

import { createDb } from "~/db/client.server";
import { user } from "~/db/schema";
import { appContext, type AppContext } from "~/lib/app-context.server";
import { getAuth } from "~/lib/auth.server";
import { loadConfig } from "~/lib/config.server";

/** Matches APP_URL in wrangler.jsonc, so Better Auth's origin checks pass. */
export const APP_URL = "http://localhost:5173";

/** The test env (see vitest.config.ts) with some values replaced. */
export function testEnv(overrides: Partial<Record<keyof Env, unknown>> = {}): Env {
  return { ...env, ...overrides } as Env;
}

/** The context workers/handler.ts builds for a request, for calling loaders and actions directly. */
export function createAppContext(appEnv: Env = env): { context: RouterContextProvider; app: AppContext } {
  const app: AppContext = {
    env: appEnv,
    ctx: createExecutionContext(),
    config: loadConfig(appEnv),
    db: createDb(appEnv.DB),
    requestId: "test-request",
    responseHeaders: new Headers(),
  };
  const context = new RouterContextProvider();
  context.set(appContext, app);
  return { context, app };
}

/** Loader/action arguments for a request. */
export function routeArgs(request: Request, context: RouterContextProvider) {
  return { request, context, params: {}, url: new URL(request.url), pattern: new URL(request.url).pathname };
}

export function get(path: string, cookie?: string): Request {
  return new Request(new URL(path, APP_URL), { headers: cookie ? { Cookie: cookie } : {} });
}

export function post(path: string, fields: Record<string, string>, cookie?: string): Request {
  return new Request(new URL(path, APP_URL), {
    method: "POST",
    body: new URLSearchParams(fields),
    headers: { ...(cookie ? { Cookie: cookie } : {}), Origin: APP_URL },
  });
}

/** Runs a loader or action and returns what it threw (React Router redirects are thrown Responses). */
export async function thrownBy(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the call to throw");
}

/** Creates a user with a confirmed email address and signs them in. Returns the id, a Cookie header value and the password. */
export async function createSignedInUser(
  email: string,
  name = "Test User",
): Promise<{ id: string; cookie: string; password: string }> {
  const { app } = createAppContext();
  const auth = getAuth(app);
  const password = `test-password-${crypto.randomUUID()}`;
  await auth.api.signUpEmail({ body: { name, email, password } });
  await app.db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
  const response = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  if (!response.ok) throw new Error(`Sign-in failed with status ${response.status}`);
  const cookie = response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0])
    .join("; ");
  const row = await app.db.select({ id: user.id }).from(user).where(eq(user.email, email)).get();
  if (!row) throw new Error("User was not created");
  return { id: row.id, cookie, password };
}
