import { Download, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";

import { FormAlert } from "~/components/form-alert";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { requireUser } from "~/lib/auth.server";
import { authErrorMessage, getAuthClient } from "~/lib/auth-client";
import { formText } from "~/lib/forms";
import { site } from "~/lib/site";

import type { Route } from "./+types/account";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Account · ${site.name}` }];
}

/**
 * Export my data and delete my account. The page has no action: the export is a GET (account/export.csv) and the
 * deletion goes from the browser to Better Auth's /delete-user, which checks the password, its origin and its rate
 * limit (auth-config.server.ts).
 */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { user } = await requireUser(request, context);
  return { user: { name: user.name, email: user.email, createdAt: user.createdAt } };
}

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

export default function Account({ loaderData }: Route.ComponentProps) {
  const { user } = loaderData;
  return (
    <div className="flex max-w-2xl flex-col gap-8 py-8 sm:py-12">
      <header className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">Your account</h1>
        <p className="wrap-anywhere text-muted-foreground">
          {user.name} · {user.email} · since {dateFormat.format(new Date(user.createdAt))}
        </p>
      </header>

      <section aria-labelledby="export-heading">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 id="export-heading" className="text-xl font-semibold">
                Export your data
              </h2>
            </CardTitle>
            <CardDescription>
              One spreadsheet file (CSV) with everything {site.name} stores about you: your account, your sign-ins,
              every row you&apos;ve added, and how many days you&apos;ve used it and the last one (not what you did).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline" className="w-fit">
              {/* A plain link: the browser downloads the file. */}
              <a href="/account/export.csv" download>
                <Download aria-hidden="true" />
                Download my data
              </a>
            </Button>
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="delete-heading">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 id="delete-heading" className="text-xl font-semibold">
                Delete your account
              </h2>
            </CardTitle>
            <CardDescription>
              This deletes your account and everything you&apos;ve added, straight away. It can&apos;t be undone, so
              download your data first if you want a copy. Records of payments stay with Stripe, which handles them, and
              our copy no longer names you.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <DeleteAccountForm />
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

function DeleteAccountForm() {
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    const { error } = await getAuthClient().deleteUser({ password: formText(form, "password") });
    if (error) {
      setError(authErrorMessage(error, "Couldn't delete your account. Try again."));
      setPending(false);
      return;
    }
    void navigate("/sign-in?notice=account-deleted", { replace: true });
  }

  return (
    <form method="post" onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      {error ? <FormAlert tone="error" title={error} /> : null}
      <Field>
        <FieldLabel htmlFor="delete-password">Your password</FieldLabel>
        <Input
          id="delete-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          aria-describedby="delete-password-hint"
        />
        <FieldDescription id="delete-password-hint">
          We ask for it so nobody else can delete your account.
        </FieldDescription>
      </Field>
      <Button type="submit" variant="destructive" className="self-start" disabled={pending}>
        <Trash2 aria-hidden="true" />
        {pending ? "Deleting…" : "Delete my account"}
      </Button>
    </form>
  );
}
