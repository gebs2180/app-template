/** Mounts Better Auth's HTTP handler at /api/auth/* (sign-up, sign-in, verification links, password reset...). */
import { getApp } from "~/lib/app-context.server";
import { getAuth } from "~/lib/auth.server";

import type { Route } from "./+types/api.auth";

export async function loader({ request, context }: Route.LoaderArgs) {
  return getAuth(getApp(context)).handler(request);
}

export async function action({ request, context }: Route.ActionArgs) {
  return getAuth(getApp(context)).handler(request);
}
