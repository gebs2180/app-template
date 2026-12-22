import { useState } from "react";
import {
  isRouteErrorResponse,
  Link,
  Links,
  Meta,
  NavLink,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLocation,
  useNavigate,
  useRouteLoaderData,
} from "react-router";

import { EarlyAccessBanner, MaintenanceBanner, SupportLink } from "~/components/site-notices";
import { Button } from "~/components/ui/button";
import { isAdmin } from "~/lib/admin.server";
import { getApp } from "~/lib/app-context.server";
import { getOptionalUser } from "~/lib/auth.server";
import { getAuthClient } from "~/lib/auth-client";
import { site } from "~/lib/site";
import { cn } from "~/lib/utils";

import type { Route } from "./+types/root";
import "./app.css";

export function meta(_: Route.MetaArgs) {
  return [{ title: site.name }, { name: "description", content: site.description }];
}

export const links: Route.LinksFunction = () => [{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" }];

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await getOptionalUser(request, context);
  const { config } = getApp(context);
  return {
    user: session ? { name: session.user.name, isAdmin: isAdmin(config, session.user) } : null,
    // "Create account" links show only while anyone may sign up; invitees arrive by their invite link.
    publicSignup: config.features.access === "open",
    waitlist: config.features.waitlist,
    supportEmail: config.supportEmail ?? null,
    maintenanceBanner: config.maintenanceBanner ?? null,
    earlyAccess: config.earlyAccessBanner,
  };
}

export function Layout({ children }: { children: React.ReactNode }) {
  // Undefined when the root loader didn't run (e.g. it threw): no banner or support line then.
  const data = useRouteLoaderData<typeof loader>("root");
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body className="min-h-dvh">
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          Skip to main content
        </a>
        <div className="flex min-h-dvh flex-col">
          <MaintenanceBanner message={data?.maintenanceBanner} />
          <EarlyAccessBanner on={data?.earlyAccess} />
          <SiteHeader />
          <main id="main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-4 focus:outline-none sm:px-6">
            {children}
          </main>
          <footer className="border-t border-border">
            <p className="mx-auto flex w-full max-w-5xl flex-wrap justify-between gap-3 px-4 py-6 text-sm text-muted-foreground sm:px-6">
              <span>{site.name}</span>
              <span className="flex flex-wrap gap-3">
                <SupportLink email={data?.supportEmail} />
                {/* The privacy note sits next to the waitlist form on the home page. */}
                <PrivacyLink />
              </span>
            </p>
          </footer>
        </div>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

/**
 * A link target on the home page that keeps the home page's query string. Dropping `?utm_source=` would reload the
 * page as an unknown visitor and credit a later signup to the wrong source. React Router's own `?index` (left in the
 * URL after the waitlist form posts) is dropped.
 */
function useHomeTarget(hash = "") {
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(pathname === "/" ? search : "");
  params.delete("index");
  const query = params.toString();
  return { pathname: "/", search: query ? `?${query}` : "", hash };
}

function PrivacyLink() {
  const data = useRouteLoaderData<typeof loader>("root");
  const target = useHomeTarget("#privacy");
  if (!data?.waitlist) return null;
  return (
    <Link to={target} className="underline underline-offset-4">
      Privacy
    </Link>
  );
}

function SiteHeader() {
  const home = useHomeTarget();
  // Undefined when the root loader didn't run (an unknown address, or it threw): no account links then, because
  // whether sign-up is open, or who is signed in, isn't known.
  const data = useRouteLoaderData<typeof loader>("root");
  const user = data?.user ?? null;
  const navLink = ({ isActive }: { isActive: boolean }) =>
    cn(
      "rounded-md px-2 py-1 text-sm font-medium underline-offset-4 hover:underline",
      isActive && "underline decoration-2",
    );

  return (
    <header className="border-b border-border bg-card">
      <nav
        aria-label="Main"
        className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6"
      >
        <Link to={home} className="rounded-md text-lg font-semibold tracking-tight">
          {site.name}
        </Link>
        <ul className="flex items-center gap-2">
          {user ? (
            <>
              {user.isAdmin ? (
                <li>
                  <NavLink to="/admin" className={navLink}>
                    Admin
                  </NavLink>
                </li>
              ) : null}
              <li>
                <NavLink to="/dashboard" className={navLink}>
                  Dashboard
                </NavLink>
              </li>
              <li>
                <NavLink to="/account" className={navLink}>
                  Account
                </NavLink>
              </li>
              <li>
                <SignOutButton />
              </li>
            </>
          ) : data?.publicSignup ? (
            <>
              <li>
                <NavLink to="/sign-in" className={navLink}>
                  Sign in
                </NavLink>
              </li>
              <li>
                <Button asChild size="sm">
                  <Link to="/sign-up">Create account</Link>
                </Button>
              </li>
            </>
          ) : null}
        </ul>
      </nav>
    </header>
  );
}

function SignOutButton() {
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() => {
        setPending(true);
        void getAuthClient()
          .signOut()
          .finally(() => {
            setPending(false);
            void navigate("/sign-in?notice=signed-out", { replace: true });
          });
      }}
    >
      {pending ? "Signing out…" : "Sign out"}
    </Button>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let details = "An unexpected error occurred. Try again in a moment.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    if (error.status === 404) {
      title = "Page not found";
      details = "The page you're looking for doesn't exist or has moved.";
    } else {
      title = `Error ${error.status}`;
      details = error.statusText || details;
    }
  } else if (import.meta.env.DEV && error instanceof Error) {
    // Details only in development: production error pages never show internals.
    details = error.message;
    stack = error.stack;
  }

  return (
    <div className="flex flex-col gap-4 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <p className="text-muted-foreground">{details}</p>
      <p>
        <Link to="/" className="font-medium text-primary underline underline-offset-4">
          Go to the home page
        </Link>
      </p>
      {stack ? (
        <pre className="overflow-x-auto rounded-md bg-muted p-4 text-sm">
          <code>{stack}</code>
        </pre>
      ) : null}
    </div>
  );
}
