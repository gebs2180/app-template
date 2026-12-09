/** GET /admin/waitlist.csv: every waitlist row, for the owner only. */
import { listWaitlist, requireAdmin, waitlistCsv } from "~/lib/admin.server";
import { getApp } from "~/lib/app-context.server";

import type { Route } from "./+types/admin.waitlist-csv";

export async function loader({ request, context }: Route.LoaderArgs) {
  await requireAdmin(request, context);
  return new Response(waitlistCsv(await listWaitlist(getApp(context).db)), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="waitlist.csv"',
      "Cache-Control": "no-store",
    },
  });
}
