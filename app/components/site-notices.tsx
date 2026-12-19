import { site } from "~/lib/site";

/**
 * MAINTENANCE_BANNER, at the top of every page while it is set. Zach turns it on and off with `wrangler secret put` /
 * `wrangler secret delete`, no code change (docs/ops/monitoring.md). Plain text only: React escapes it.
 */
export function MaintenanceBanner({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <div role="status" className="border-b border-border bg-muted">
      <p className="mx-auto w-full max-w-5xl px-4 py-3 text-sm font-medium sm:px-6">{message}</p>
    </div>
  );
}

/**
 * EARLY_ACCESS_BANNER: a quiet note on every page that accounts are free while the app is in early access. It sits
 * under the maintenance banner, which is the more urgent of the two. A landmark with its own label, so screen reader
 * users can find it and skip it, and not a live region: it is there from the first paint.
 */
export function EarlyAccessBanner({ on }: { on: boolean | null | undefined }) {
  if (!on) return null;
  return (
    <aside aria-label="Early access" className="border-b border-border bg-accent text-accent-foreground">
      <p className="mx-auto w-full max-w-5xl px-4 py-2 text-sm sm:px-6">
        <strong className="font-semibold">Free early access.</strong> {site.name} is still being built: accounts are
        free while we try it out, and things may change.
      </p>
    </aside>
  );
}

/** SUPPORT_EMAIL in the footer; it is also the Reply-To on the app's email. */
export function SupportLink({ email }: { email: string | null | undefined }) {
  if (!email) return null;
  return (
    <span>
      Help:{" "}
      <a href={`mailto:${email}`} className="underline underline-offset-4">
        {email}
      </a>
    </span>
  );
}
