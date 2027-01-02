import { redirect } from "react-router";

import { AuthLayout } from "~/components/auth-layout";
import { TextLink } from "~/components/text-link";
import { getOptionalUser } from "~/lib/auth.server";
import { safeRedirectPath, withRedirectTo } from "~/lib/redirects";
import { site } from "~/lib/site";

import type { Route } from "./+types/verify-email";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Confirm your email · ${site.name}` }];
}

/**
 * Better Auth sends the emailed link to /api/auth/verify-email, which confirms the address, signs the person in and
 * redirects here (or here with ?error=... when the token is invalid or expired). See verifyEmailCallbackURL.
 */
export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const redirectTo = safeRedirectPath(url.searchParams.get("redirectTo"));
  const failed = url.searchParams.has("error");
  if (!failed && (await getOptionalUser(request, context))) throw redirect(redirectTo);
  return { failed, signInPath: withRedirectTo("/sign-in", redirectTo) };
}

export default function VerifyEmail({ loaderData }: Route.ComponentProps) {
  const { failed, signInPath } = loaderData;
  if (failed) {
    return (
      <AuthLayout title="This link has expired">
        <div className="flex flex-col gap-4">
          <p>Confirmation links work once and expire after 1 hour.</p>
          <p>
            <TextLink to={signInPath}>Sign in</TextLink> to get a fresh link. If none comes,{" "}
            <TextLink to="/forgot-password">choose a new password</TextLink>: that also confirms your address.
          </p>
        </div>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Email confirmed">
      <p>
        Your email address is confirmed. <TextLink to={signInPath}>Sign in</TextLink> to continue.
      </p>
    </AuthLayout>
  );
}
