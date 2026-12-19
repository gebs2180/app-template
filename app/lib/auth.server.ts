/**
 * Auth helpers for loaders and actions.
 *
 * Guard rule: every loader AND action that needs a signed-in user calls `requireUser`. React Router runs loaders
 * in parallel and lets clients call any route's loader or action directly, so a parent route's check does not
 * protect its children.
 */
import { waitUntil } from "cloudflare:workers";
import { redirect, type RouterContextProvider } from "react-router";

import { noteActiveDay } from "./activity.server";
import { getApp, type AppContext } from "./app-context.server";
import { createAuth, type Auth } from "./auth-config.server";
import type { AppConfig } from "./config.server";
import { getMailer } from "./mailer.server";
import { site } from "./site";

const instances = new WeakMap<AppConfig, Auth>();

/** One Better Auth instance per isolate and configuration (building it on every request wastes CPU). */
export function getAuth(app: Pick<AppContext, "config" | "db">): Auth {
  let auth = instances.get(app.config);
  if (!auth) {
    auth = createAuth({
      db: app.db,
      config: app.config,
      mailer: getMailer(app),
      waitUntil,
      appName: site.name,
    });
    instances.set(app.config, auth);
  }
  return auth;
}

type SessionResult = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;
export type SessionUser = SessionResult["user"];
export type Session = SessionResult["session"];

/**
 * The signed-in user and session, or null. Forwards any refreshed session cookie to the response, and counts the day
 * as one of the user's active days (activity.server.ts).
 */
export async function getOptionalUser(
  request: Request,
  context: Readonly<RouterContextProvider>,
): Promise<SessionResult | null> {
  const app = getApp(context);
  const { headers, response } = await getAuth(app).api.getSession({
    headers: request.headers,
    returnHeaders: true,
  });
  for (const cookie of headers.getSetCookie()) app.responseHeaders.append("Set-Cookie", cookie);
  if (response) noteActiveDay(app, response.user.id);
  return response;
}

/** The signed-in user and session; otherwise throws a redirect to /sign-in that returns here afterwards. */
export async function requireUser(request: Request, context: Readonly<RouterContextProvider>): Promise<SessionResult> {
  const result = await getOptionalUser(request, context);
  if (!result) {
    const url = new URL(request.url);
    const params = new URLSearchParams({ redirectTo: `${url.pathname}${url.search}` });
    throw redirect(`/sign-in?${params.toString()}`);
  }
  return result;
}
