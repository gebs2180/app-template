import { desc, eq } from "drizzle-orm";
import { Trash2 } from "lucide-react";
import { data, redirect, useFetcher, useNavigation } from "react-router";
import { z } from "zod";

import { FormAlert } from "~/components/form-alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "~/components/ui/card";
import { Field, FieldError, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { ownedBy } from "~/db/owned.server";
import { note, type PurchaseStatus } from "~/db/schema";
import { getApp } from "~/lib/app-context.server";
import { requireUser } from "~/lib/auth.server";
import { formText } from "~/lib/forms";
import { log, serializeError } from "~/lib/log.server";
import { createCheckoutSession, listPurchases } from "~/lib/payments.server";
import { EXAMPLE_PRODUCT, findProduct, formatPrice } from "~/lib/products";
import { site } from "~/lib/site";
import { createStripe } from "~/lib/stripe.server";

import type { Route } from "./+types/dashboard";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Dashboard · ${site.name}` }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { user } = await requireUser(request, context);
  const { db, config } = getApp(context);
  const mine = ownedBy(db, user.id);
  const [notes, purchases] = await Promise.all([
    mine
      .select(note, { id: note.id, body: note.body, createdAt: note.createdAt })
      .orderBy(desc(note.createdAt))
      .limit(50),
    listPurchases(db, user.id),
  ]);
  return {
    user: { name: user.name, email: user.email },
    notes,
    purchases,
    product: EXAMPLE_PRODUCT,
    showCheckout: config.features.checkout,
    checkoutEnabled: config.stripe !== undefined,
    checkoutCancelled: new URL(request.url).searchParams.get("checkout") === "cancelled",
  };
}

const NoteInput = z.object({
  body: z.string().trim().min(1, "Write something first.").max(500, "Keep notes under 500 characters."),
});

export async function action({ request, context }: Route.ActionArgs) {
  const { user } = await requireUser(request, context);
  const { db, config } = getApp(context);
  const mine = ownedBy(db, user.id);
  const form = await request.formData();

  switch (form.get("intent")) {
    case "add-note": {
      const parsed = NoteInput.safeParse({ body: form.get("body") });
      if (!parsed.success) {
        return data({ intent: "add-note", error: parsed.error.issues[0]?.message ?? "Invalid note." }, { status: 400 });
      }
      await mine.insert(note, { body: parsed.data.body });
      return { intent: "add-note", error: null };
    }
    case "delete-note": {
      const id = formText(form, "id");
      // The id comes from the client: ownedBy only ever matches the signed-in user's own rows.
      await mine.delete(note, eq(note.id, id));
      return { intent: "delete-note", error: null };
    }
    case "checkout": {
      if (!config.features.checkout) {
        return data({ intent: "checkout", error: "Checkout is switched off." }, { status: 404 });
      }
      const product = findProduct(formText(form, "productId"));
      if (!product) return data({ intent: "checkout", error: "Unknown product." }, { status: 400 });
      if (!config.stripe) {
        return data({ intent: "checkout", error: "Checkout isn't configured yet." }, { status: 503 });
      }
      let checkoutUrl: string;
      try {
        checkoutUrl = await createCheckoutSession({
          stripe: createStripe(config.stripe),
          db,
          appUrl: config.appUrl,
          product,
          customer: { id: user.id, email: user.email },
        });
      } catch (error) {
        log.error("stripe.checkout.failed", { error: serializeError(error) });
        return data({ intent: "checkout", error: "Couldn't start checkout. Try again." }, { status: 502 });
      }
      throw redirect(checkoutUrl, 303);
    }
    default:
      return data({ intent: null, error: "Unknown action." }, { status: 400 });
  }
}

const STATUS_LABEL: Record<PurchaseStatus, string> = {
  pending: "Processing",
  paid: "Paid",
  failed: "Failed",
  expired: "Expired",
  refunded: "Refunded",
  charged_back: "Charged back",
};

const STATUS_VARIANT: Record<PurchaseStatus, "default" | "secondary" | "destructive" | "outline"> = {
  pending: "secondary",
  paid: "default",
  failed: "destructive",
  expired: "outline",
  refunded: "outline",
  charged_back: "destructive",
};

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default function Dashboard({ loaderData, actionData }: Route.ComponentProps) {
  const { user, notes, purchases, product, showCheckout, checkoutEnabled, checkoutCancelled } = loaderData;
  const navigation = useNavigation();
  const noteFetcher = useFetcher<typeof action>();
  const addingNote = noteFetcher.state !== "idle";
  const noteError = noteFetcher.data?.intent === "add-note" ? noteFetcher.data.error : null;
  const checkoutPending = navigation.state !== "idle" && navigation.formData?.get("intent") === "checkout";
  const checkoutError = actionData?.intent === "checkout" ? actionData.error : null;

  return (
    <div className="flex flex-col gap-8 py-8 sm:py-12">
      <header className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">Hello, {user.name}</h1>
        <p className="wrap-anywhere text-muted-foreground">Signed in as {user.email}</p>
      </header>

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="notes-heading" className="min-w-0">
          <Card className="h-full">
            <CardHeader>
              <CardTitle>
                <h2 id="notes-heading" className="text-xl font-semibold">
                  Notes
                </h2>
              </CardTitle>
              <CardDescription>An example table: rows belong to your account.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-6">
              <noteFetcher.Form
                method="post"
                className="flex flex-col gap-3"
                onSubmit={(event) => {
                  // Clear the field once the note is on its way.
                  const formElement = event.currentTarget;
                  queueMicrotask(() => formElement.reset());
                }}
              >
                <input type="hidden" name="intent" value="add-note" />
                <Field data-invalid={noteError ? true : undefined}>
                  <FieldLabel htmlFor="note-body">New note</FieldLabel>
                  <Input
                    id="note-body"
                    name="body"
                    required
                    maxLength={500}
                    autoComplete="off"
                    aria-invalid={noteError ? true : undefined}
                    aria-describedby={noteError ? "note-error" : undefined}
                  />
                  {noteError ? <FieldError id="note-error">{noteError}</FieldError> : null}
                </Field>
                <Button type="submit" className="self-start" disabled={addingNote}>
                  {addingNote ? "Adding…" : "Add note"}
                </Button>
              </noteFetcher.Form>

              {notes.length === 0 ? (
                <p className="text-muted-foreground">No notes yet.</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border" aria-label="Your notes">
                  {notes.map((item) => (
                    <NoteRow key={item.id} id={item.id} body={item.body} createdAt={item.createdAt} />
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </section>

        <section aria-labelledby="checkout-heading" className="min-w-0" hidden={!showCheckout}>
          <Card className="h-full">
            <CardHeader>
              <CardTitle>
                <h2 id="checkout-heading" className="text-xl font-semibold">
                  {product.name}
                </h2>
              </CardTitle>
              <CardDescription>{product.description}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="text-2xl font-semibold">{formatPrice(product.unitAmount, product.currency)}</p>
              {checkoutCancelled ? <FormAlert tone="success" title="Checkout cancelled. You weren't charged." /> : null}
              {checkoutError ? <FormAlert tone="error" title={checkoutError} /> : null}
              {checkoutEnabled ? (
                <form method="post">
                  <input type="hidden" name="intent" value="checkout" />
                  <input type="hidden" name="productId" value={product.id} />
                  <Button type="submit" size="lg" disabled={checkoutPending}>
                    {checkoutPending ? "Opening checkout…" : "Buy with Stripe (test mode)"}
                  </Button>
                </form>
              ) : (
                <p className="text-muted-foreground">
                  Checkout is off: add STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET to .dev.vars to try it.
                </p>
              )}
            </CardContent>
            <CardFooter className="flex-col items-stretch gap-3">
              <h3 className="text-sm font-semibold">Your purchases</h3>
              {purchases.length === 0 ? (
                <p className="text-sm text-muted-foreground">None yet.</p>
              ) : (
                <ul className="flex flex-col gap-2 text-sm" aria-label="Your purchases">
                  {purchases.map((item) => (
                    <li key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {findProduct(item.productId)?.name ?? item.productId}
                        {item.amountTotal !== null && item.currency
                          ? ` · ${formatPrice(item.amountTotal, item.currency)}`
                          : null}
                        <span className="text-muted-foreground"> · {dateFormat.format(item.createdAt)} UTC</span>
                      </span>
                      <Badge variant={STATUS_VARIANT[item.status]}>{STATUS_LABEL[item.status]}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardFooter>
          </Card>
        </section>
      </div>
    </div>
  );
}

function NoteRow({ id, body, createdAt }: { id: string; body: string; createdAt: Date }) {
  const fetcher = useFetcher();
  const deleting = fetcher.state !== "idle";
  return (
    <li className="flex items-start justify-between gap-4 py-3" hidden={deleting}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="break-words">{body}</p>
        <p className="text-sm text-muted-foreground">{dateFormat.format(createdAt)} UTC</p>
      </div>
      <fetcher.Form method="post">
        <input type="hidden" name="intent" value="delete-note" />
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="ghost" size="icon" aria-label={`Delete note: ${body.slice(0, 40)}`}>
          <Trash2 aria-hidden="true" />
        </Button>
      </fetcher.Form>
    </li>
  );
}
