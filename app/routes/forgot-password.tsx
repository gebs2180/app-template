import { useState } from "react";

import { AuthLayout } from "~/components/auth-layout";
import { FormAlert } from "~/components/form-alert";
import { TextLink } from "~/components/text-link";
import { Button } from "~/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { authErrorMessage, getAuthClient } from "~/lib/auth-client";
import { formText } from "~/lib/forms";
import { site } from "~/lib/site";

import type { Route } from "./+types/forgot-password";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Reset your password · ${site.name}` }];
}

export default function ForgotPassword() {
  const [status, setStatus] = useState<"idle" | "submitting" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setStatus("submitting");
    setError(null);
    const { error } = await getAuthClient().requestPasswordReset({
      email: formText(form, "email").trim(),
      redirectTo: "/reset-password",
    });
    if (error) {
      setError(authErrorMessage(error));
      setStatus("idle");
      return;
    }
    setStatus("sent");
  }

  return (
    <AuthLayout
      title="Reset your password"
      description="Enter your account's email address and we'll send you a link to choose a new password."
      footer={
        <p>
          Remembered it? <TextLink to="/sign-in">Sign in</TextLink>
        </p>
      }
    >
      {status === "sent" ? (
        <FormAlert tone="success" title="Check your email">
          If an account exists for that address, look for our newest reset link, in your spam folder too. We send only a
          few an hour, and each works for 1 hour.
        </FormAlert>
      ) : (
        <form method="post" onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
          {error ? (
            <FormAlert tone="error" title="Couldn't send the link">
              {error}
            </FormAlert>
          ) : null}
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" name="email" type="email" autoComplete="email" required spellCheck={false} />
            </Field>
          </FieldGroup>
          <Button type="submit" size="lg" disabled={status === "submitting"}>
            {status === "submitting" ? "Sending…" : "Send reset link"}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
