import { useState } from "react";
import { redirect } from "react-router";

import { AuthLayout } from "~/components/auth-layout";
import { FormAlert } from "~/components/form-alert";
import { TextLink } from "~/components/text-link";
import { Button } from "~/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { getApp } from "~/lib/app-context.server";
import { authErrorMessage, getAuthClient } from "~/lib/auth-client";
import { getOptionalUser } from "~/lib/auth.server";
import { formText } from "~/lib/forms";
import { safeRedirectPath, verifyEmailCallbackURL, withRedirectTo } from "~/lib/redirects";
import { site } from "~/lib/site";

import type { Route } from "./+types/sign-in";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Sign in · ${site.name}` }];
}

const NOTICES: Record<string, string> = {
  "password-reset": "Your password was changed. Sign in with the new one.",
  "email-confirmed": "Your email address is confirmed. Sign in with the password you just chose.",
  "signed-out": "You're signed out.",
  "account-deleted": "Your account and everything in it are deleted.",
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const redirectTo = safeRedirectPath(url.searchParams.get("redirectTo"));
  if (await getOptionalUser(request, context)) throw redirect(redirectTo);
  const notice = NOTICES[url.searchParams.get("notice") ?? ""] ?? null;
  return { redirectTo, notice, publicSignup: getApp(context).config.features.access === "open" };
}

export default function SignIn({ loaderData }: Route.ComponentProps) {
  const { redirectTo, notice, publicSignup } = loaderData;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSubmitting(true);
    setError(null);
    const { error } = await getAuthClient().signIn.email({
      email: formText(form, "email").trim(),
      password: formText(form, "password"),
      // Used when the address isn't confirmed yet: Better Auth emails a fresh link that comes back to redirectTo.
      callbackURL: verifyEmailCallbackURL(redirectTo),
    });
    if (error) {
      setSubmitting(false);
      setError(authErrorMessage(error));
      return;
    }
    // A full page load, so every loader (and the header) runs again with the new session cookie.
    // redirectTo already passed safeRedirectPath in the loader.
    window.location.replace(redirectTo);
  }

  return (
    <AuthLayout
      title="Sign in"
      description={`Welcome back to ${site.name}.`}
      footer={
        <>
          {publicSignup ? (
            <p>
              New here? <TextLink to={withRedirectTo("/sign-up", redirectTo)}>Create an account</TextLink>
            </p>
          ) : null}
          <p>
            <TextLink to="/forgot-password">Forgot your password?</TextLink>
          </p>
        </>
      }
    >
      {/* method="post" so that, if scripts fail to load, a submit never puts the password in the URL. */}
      <form method="post" onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
        {error ? (
          <FormAlert tone="error" title="Couldn't sign you in">
            {error}
          </FormAlert>
        ) : null}
        {!error && notice ? <FormAlert tone="success" title={notice} /> : null}
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input id="email" name="email" type="email" autoComplete="email" required spellCheck={false} />
          </Field>
          <Field>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <Input id="password" name="password" type="password" autoComplete="current-password" required />
          </Field>
        </FieldGroup>
        <Button type="submit" size="lg" disabled={submitting}>
          {submitting ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </AuthLayout>
  );
}
