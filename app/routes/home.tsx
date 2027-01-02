/**
 * The home page. With the landing-page stack on (WAITLIST_ENABLED), it is a landing page with a waitlist form and
 * the privacy note that goes with it; with it off, a plain welcome with sign-up and sign-in. With PRICE_CLICK_PLANS set
 * too, plan cards with "Choose plan" sit above the waitlist (app/components/price-click.tsx). Replace the copy marked
 * "Template copy" with the app's own before the page goes out.
 */
import { data, Form, Link, useNavigation, useRouteLoaderData } from "react-router";

import { FormAlert } from "~/components/form-alert";
import { PlanCards } from "~/components/price-click";
import { Turnstile } from "~/components/turnstile";
import { WhoRunsThis } from "~/components/who-runs-this";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { getApp } from "~/lib/app-context.server";
import { site } from "~/lib/site";
import { trafficSource } from "~/lib/traffic";
import { HONEYPOT_FIELD, PRIVACY_EMAIL, WAITLIST_LIMITS, WAITLIST_QUESTION } from "~/lib/waitlist";
import { joinWaitlist } from "~/lib/waitlist.server";

import type { loader as rootLoader } from "../root";
import type { Route } from "./+types/home";

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    { title: site.name },
    { name: "description", content: site.description },
    // Only the launched site belongs in search results.
    ...(loaderData?.indexable ? [] : [{ name: "robots", content: "noindex" }]),
  ];
}

export function loader({ request, context }: Route.LoaderArgs) {
  const { config } = getApp(context);
  const waitlist = config.features.waitlist
    ? {
        source: trafficSource(new URL(request.url).searchParams.get("utm_source")),
        turnstileSiteKey: config.turnstile?.siteKey ?? null,
        // The disclosed price click: only while PRICE_CLICK_PLANS is set (config refuses it beside checkout).
        ...(config.priceClick ? { plans: config.priceClick.plans } : {}),
      }
    : null;
  return { waitlist, indexable: config.appEnv === "production" };
}

export async function action({ request, context }: Route.ActionArgs) {
  const app = getApp(context);
  if (!app.config.features.waitlist) throw data(null, { status: 404 });
  const result = await joinWaitlist(app, request, await request.formData());
  return result.joined ? result : data(result, { status: result.status });
}

export default function Home({ loaderData, actionData }: Route.ComponentProps) {
  const { waitlist } = loaderData;
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const signedIn = Boolean(root?.user);
  const publicSignup = root?.publicSignup !== false;
  return (
    <div className="flex flex-col gap-12 py-10 sm:py-16">
      <section className="flex flex-col items-start gap-6" aria-labelledby="home-heading">
        <h1 id="home-heading" className="max-w-2xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          {site.name}
        </h1>
        <p className="max-w-xl text-lg text-muted-foreground">{site.description}</p>
        <div className="flex flex-wrap gap-3">
          {signedIn ? (
            <Button asChild size="lg">
              <Link to="/dashboard">Go to your dashboard</Link>
            </Button>
          ) : publicSignup ? (
            <>
              <Button asChild size="lg">
                <Link to="/sign-up">Create an account</Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link to="/sign-in">Sign in</Link>
              </Button>
            </>
          ) : null}
          {waitlist && !signedIn ? (
            <Button asChild size="lg" variant={publicSignup ? "ghost" : "default"}>
              <a href="#waitlist">Join the waitlist</a>
            </Button>
          ) : null}
        </div>
      </section>

      {waitlist ? (
        <>
          {waitlist.plans ? <PlanCards plans={waitlist.plans} waitlistFieldId="email" /> : null}
          <section
            id="waitlist"
            className="flex max-w-xl scroll-mt-4 flex-col gap-5"
            aria-labelledby="waitlist-heading"
          >
            <h2 id="waitlist-heading" className="text-xl font-semibold">
              Join the waitlist
            </h2>
            {actionData?.joined ? (
              <FormAlert tone="success" title="You're on the list">
                {/* Template copy */}
                Thank you. We&apos;ll email you when {site.name} is ready.
              </FormAlert>
            ) : (
              <WaitlistForm waitlist={waitlist} actionData={actionData} />
            )}
            <WhoRunsThis />
          </section>
          <PrivacyNote priceClick={Boolean(waitlist.plans)} />
        </>
      ) : null}
    </div>
  );
}

function WaitlistForm({
  waitlist,
  actionData,
}: {
  waitlist: NonNullable<Route.ComponentProps["loaderData"]["waitlist"]>;
  actionData: Route.ComponentProps["actionData"];
}) {
  const navigation = useNavigation();
  const submitting = navigation.state !== "idle" && navigation.formMethod === "POST";
  const failed = actionData && !actionData.joined ? actionData : null;
  return (
    <Form method="post" preventScrollReset className="flex flex-col gap-6">
      {failed ? (
        <FormAlert tone="error" title="Couldn't add you yet">
          {failed.error}
        </FormAlert>
      ) : null}
      <input type="hidden" name="utmSource" value={waitlist.source} />
      {/* Honeypot: off screen, out of the tab order and hidden from screen readers. */}
      <div className="absolute -left-[10000px]" aria-hidden="true">
        <label htmlFor={HONEYPOT_FIELD}>Leave this empty</label>
        <input id={HONEYPOT_FIELD} name={HONEYPOT_FIELD} type="text" tabIndex={-1} autoComplete="off" />
      </div>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="email">Email</FieldLabel>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            spellCheck={false}
            maxLength={WAITLIST_LIMITS.email}
            defaultValue={failed?.values.email}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="name">Name (optional)</FieldLabel>
          <Input
            id="name"
            name="name"
            autoComplete="name"
            maxLength={WAITLIST_LIMITS.name}
            defaultValue={failed?.values.name}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="answer">{WAITLIST_QUESTION} (optional)</FieldLabel>
          <Textarea
            id="answer"
            name="answer"
            aria-describedby="answer-hint"
            maxLength={WAITLIST_LIMITS.answer}
            defaultValue={failed?.values.answer}
          />
          <FieldDescription id="answer-hint">
            A sentence or two is plenty. Leave out other people&apos;s names and any card numbers.
          </FieldDescription>
        </Field>
      </FieldGroup>
      {waitlist.turnstileSiteKey ? <Turnstile siteKey={waitlist.turnstileSiteKey} attempt={actionData} /> : null}
      <Button type="submit" size="lg" className="self-start" disabled={submitting}>
        {submitting ? "Joining…" : "Join the waitlist"}
      </Button>
      <p className="text-sm text-muted-foreground">
        See{" "}
        <a className="font-medium text-primary underline underline-offset-4" href="#privacy">
          what we store and why
        </a>
        .
      </p>
    </Form>
  );
}

/** What the waitlist and the page-view counts store. It must match the code: change them together. */
function PrivacyNote({ priceClick }: { priceClick: boolean }) {
  return (
    <section id="privacy" className="flex max-w-xl scroll-mt-4 flex-col gap-3" aria-labelledby="privacy-heading">
      <h2 id="privacy-heading" className="text-xl font-semibold">
        Privacy
      </h2>
      <div className="flex flex-col gap-3 text-sm text-muted-foreground">
        <p>
          <strong className="font-semibold text-foreground">What we store:</strong> your email address, your name and
          answer if you add them, the date, and which link brought you here.
        </p>
        <p>
          <strong className="font-semibold text-foreground">Why:</strong> to decide whether to build {site.name}, and to
          email you about it. We may quote answers without your name. We don&apos;t sell or share your details. If we
          decide not to build it, we delete the list.
        </p>
        <p>
          <strong className="font-semibold text-foreground">Also:</strong> we count page views by day and source,
          without cookies. To stop spam, we keep a scrambled form of your network address when you use the form, and
          delete it at the next visit to this site after a day. Cloudflare hosts this site and runs the spam check. If
          you have an account, we count how many days you use it and note the last one, not what you do. To limit how many
          account emails go to one address, we keep a scrambled form of that address too, and delete it after a day, at
          the next visit or account email.
        </p>
        {priceClick ? (
          <p>
            <strong className="font-semibold text-foreground">Plans:</strong> when you choose a plan, we count the click
            by plan and day. To count you once a day, we keep a scrambled form of your network address and browser, and
            delete it the next day. Nothing is sold and no payment details are asked for.
          </p>
        ) : null}
        <p>
          <strong className="font-semibold text-foreground">Deletion:</strong> email{" "}
          <a className="font-medium text-primary underline underline-offset-4" href={`mailto:${PRIVACY_EMAIL}`}>
            {PRIVACY_EMAIL}
          </a>{" "}
          from the address you signed up with to see or delete what we hold. If you have an account, you can download or
          delete everything from your account page, and deleting it removes the waitlist entry with the same address
          too.
        </p>
      </div>
    </section>
  );
}
