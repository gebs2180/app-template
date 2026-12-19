/** GET /admin/waitlist.csv: every waitlist row, for the owner only. */
import { data } from "react-router";

import { listWaitlist, requireAdmin, waitlistCsv } from "~/lib/admin.server";
import { getApp } from "~/lib/app-context.server";

import type { Route } from "./+types/admin.waitlist-csv";

export async function loader({ request, context }: Route.LoaderArgs) {
  await requireAdmin(request, context);
  const { db, config } = getApp(context);
  // /admin also exists for invites (ACCESS_MODE "invite"); the waitlist export only with the waitlist on.
  if (!config.features.waitlist) throw data(null, { status: 404 });
  return new Response(waitlistCsv(await listWaitlist(db)), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="waitlist.csv"',
      "Cache-Control": "no-store",
    },
  });
}
