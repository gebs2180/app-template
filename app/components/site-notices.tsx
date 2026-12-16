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
