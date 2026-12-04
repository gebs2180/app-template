import { Link, useRouteLoaderData } from "react-router";

import { Button } from "~/components/ui/button";
import { site } from "~/lib/site";

import type { loader as rootLoader } from "../root";
import type { Route } from "./+types/home";

export function meta(_: Route.MetaArgs) {
  return [{ title: site.name }, { name: "description", content: site.description }];
}

export default function Home() {
  const signedIn = Boolean(useRouteLoaderData<typeof rootLoader>("root")?.user);
  return (
    <section className="flex flex-col items-start gap-6 py-16 sm:py-24" aria-labelledby="home-heading">
      <h1 id="home-heading" className="max-w-2xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
        {site.name}
      </h1>
      <p className="max-w-xl text-lg text-muted-foreground">{site.description}</p>
      <div className="flex flex-wrap gap-3">
        {signedIn ? (
          <Button asChild size="lg">
            <Link to="/dashboard">Go to your dashboard</Link>
          </Button>
        ) : (
          <>
            <Button asChild size="lg">
              <Link to="/sign-up">Create an account</Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link to="/sign-in">Sign in</Link>
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
