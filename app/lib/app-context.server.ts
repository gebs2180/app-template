/**
 * Per-request context, created in workers/handler.ts and read in loaders and actions:
 *
 *   export async function loader({ context }: Route.LoaderArgs) {
 *     const { db, config } = getApp(context);
 *   }
 */
import { createContext, type RouterContextProvider } from "react-router";

import type { Database } from "../db/client.server";
import type { AppConfig } from "./config.server";

export interface AppContext {
  env: Env;
  ctx: ExecutionContext;
  config: AppConfig;
  db: Database;
  requestId: string;
  /**
   * Headers that must reach the final response whatever it is (a page, a redirect or an error page), such as the
   * Set-Cookie from a session refresh. workers/handler.ts appends them after React Router responds.
   */
  responseHeaders: Headers;
}

export const appContext = createContext<AppContext>();

export function getApp(context: Readonly<RouterContextProvider>): AppContext {
  return context.get(appContext);
}
