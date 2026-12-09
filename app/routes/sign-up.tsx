import { useState } from "react";
import { data, redirect } from "react-router";

import { AuthLayout } from "~/components/auth-layout";
import { FormAlert } from "~/components/form-alert";
import { TextLink } from "~/components/text-link";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "~/lib/auth-config.server";
import { getApp } from "~/lib/app-context.server";
import { authErrorMessage, getAuthClient } from "~/lib/auth-client";
import { getOptionalUser } from "~/lib/auth.server";
import { formText } from "~/lib/forms";
import { safeRedirectPath, verifyEmailCallbackURL, withRedirectTo } from "~/lib/redirects";
import { site } from "~/lib/site";

import type { Route } from "./+types/sign-up";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Create an account · ${site.name}` }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  if (!getApp(context).config.features.publicSignup) {
    throw data(null, { status: 404 });
  }
  const redirectTo = safeRedirectPath(new URL(request.url).searchParams.get("redirectTo"));
  if (await getOptionalUser(request, context)) throw redirect(redirectTo);
  return { redirectTo, minPasswordLength: MIN_PASSWORD_LENGTH, maxPasswordLength: MAX_PASSWORD_LENGTH };
}

type State =
  { status: "idle" | "submitting" } | { status: "error"; message: string } | { status: "sent"; email: string };

export default function SignUp({ loaderData }: Route.ComponentProps) {
  const { redirectTo, minPasswordLength, maxPasswordLength } = loaderData;
  const [state, setState] = useState<State>({ status: "idle" });

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = formText(form, "email").trim();
    setState({ status: "submitting" });
    const { error } = await getAuthClient().signUp.email({
      name: formText(form, "name").trim(),
      email,
      password: formText(form, "password"),
      callbackURL: verifyEmailCallbackURL(redirectTo),
    });
    if (error) {
      setState({ status: "error", message: authErrorMessage(error) });
      return;
    }
    setState({ status: "sent", email });
  }

  if (state.status === "sent") {
    return <CheckYourEmail email={state.email} redirectTo={redirectTo} />;
  }

  const submitting = state.status === "submitting";
  return (
    <AuthLayout
      title="Create an account"
      description={`Sign up for ${site.name} with your email address.`}
      footer={
        <p>
          Already have an account? <TextLink to={withRedirectTo("/sign-in", redirectTo)}>Sign in</TextLink>
        </p>
      }
    >
      {/* method="post" so that, if scripts fail to load, a submit never puts the password in the URL. */}
      <form method="post" onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
        {state.status === "error" ? (
          <FormAlert tone="error" title="Couldn't create your account">
            {state.message}
          </FormAlert>
        ) : null}
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="name">Name</FieldLabel>
            <Input id="name" name="name" autoComplete="name" required maxLength={100} />
          </Field>
          <Field>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input id="email" name="email" type="email" autoComplete="email" required spellCheck={false} />
          </Field>
          <Field>
            <FieldLabel htmlFor="password">Password</FieldLabel>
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
            <FieldDescription id="password-hint">
              At least {minPasswordLength} characters. A short sentence is easy to remember.
            </FieldDescription>
          </Field>
        </FieldGroup>
        <Button type="submit" size="lg" disabled={submitting}>
          {submitting ? "Creating account…" : "Create account"}
        </Button>
      </form>
    </AuthLayout>
  );
}

type ResendState = { status: "idle" | "sending" | "sent" } | { status: "error"; message: string };

function CheckYourEmail({ email, redirectTo }: { email: string; redirectTo: string }) {
  const [resend, setResend] = useState<ResendState>({ status: "idle" });

  async function onResend() {
    setResend({ status: "sending" });
    const { error } = await getAuthClient().sendVerificationEmail({
      email,
      callbackURL: verifyEmailCallbackURL(redirectTo),
    });
    setResend(error ? { status: "error", message: authErrorMessage(error) } : { status: "sent" });
  }

  return (
    <AuthLayout title="Check your email" description="One more step to finish creating your account.">
      <div className="flex flex-col gap-4">
        <p>
          We sent a confirmation link to <strong className="font-semibold">{email}</strong>. Open it to confirm your
          address and sign in. The link expires in 1 hour.
        </p>
        {resend.status === "sent" ? (
          <FormAlert tone="success" title="Sent again">
            If you still don&apos;t see it, check your spam folder.
          </FormAlert>
        ) : (
          <>
            {resend.status === "error" ? (
              <FormAlert tone="error" title="Couldn't send the link">
                {resend.message}
              </FormAlert>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="self-start"
              disabled={resend.status === "sending"}
              onClick={() => void onResend()}
            >
              {resend.status === "sending" ? "Sending…" : "Resend the link"}
            </Button>
          </>
        )}
      </div>
    </AuthLayout>
  );
}
