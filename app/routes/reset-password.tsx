import { useState } from "react";
import { useNavigate } from "react-router";

import { AuthLayout } from "~/components/auth-layout";
import { FormAlert } from "~/components/form-alert";
import { TextLink } from "~/components/text-link";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "~/lib/auth-config.server";
import { authErrorMessage, getAuthClient } from "~/lib/auth-client";
import { formText } from "~/lib/forms";
import { site } from "~/lib/site";

import type { Route } from "./+types/reset-password";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Choose a new password · ${site.name}` }];
}

/** Better Auth redirects here from the emailed link with ?token=..., or with ?error=INVALID_TOKEN. */
export function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  const invalid = Boolean(url.searchParams.get("error")) || !token;
  return {
    token: invalid ? null : token,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    maxPasswordLength: MAX_PASSWORD_LENGTH,
  };
}

export default function ResetPassword({ loaderData }: Route.ComponentProps) {
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { token, minPasswordLength, maxPasswordLength } = loaderData;

  if (!token) {
    return (
      <AuthLayout title="This link has expired">
        <div className="flex flex-col gap-4">
          <p>Password reset links work once and expire after 1 hour.</p>
          <p>
            <TextLink to="/forgot-password">Request a new link</TextLink>
          </p>
        </div>
      </AuthLayout>
    );
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = formText(form, "password");
    if (newPassword !== formText(form, "confirm")) {
      setError("The two passwords don't match.");
      return;
    }
    setSubmitting(true);
    setError(null);
    const { error } = await getAuthClient().resetPassword({ newPassword, token: token as string });
    setSubmitting(false);
    if (error) {
      setError(authErrorMessage(error));
      return;
    }
    await navigate("/sign-in?notice=password-reset", { replace: true });
  }

  return (
    <AuthLayout title="Choose a new password" description="You'll be signed out on all your devices.">
      <form method="post" onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
        {error ? (
          <FormAlert tone="error" title="Couldn't change your password">
            {error}
          </FormAlert>
        ) : null}
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="password">New password</FieldLabel>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={minPasswordLength}
              maxLength={maxPasswordLength}
              aria-describedby="password-hint"
            />
            <FieldDescription id="password-hint">At least {minPasswordLength} characters.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="confirm">Repeat the new password</FieldLabel>
            <Input
              id="confirm"
              name="confirm"
              type="password"
              autoComplete="new-password"
              required
              minLength={minPasswordLength}
              maxLength={maxPasswordLength}
            />
          </Field>
        </FieldGroup>
        <Button type="submit" size="lg" disabled={submitting}>
          {submitting ? "Saving…" : "Save new password"}
        </Button>
      </form>
    </AuthLayout>
  );
}
