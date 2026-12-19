/** GET /account/export.csv: everything stored about the signed-in user, for them only. */
import { exportAccountCsv } from "~/lib/account.server";
import { getApp } from "~/lib/app-context.server";
import { requireUser } from "~/lib/auth.server";

import type { Route } from "./+types/account.export-csv";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { user } = await requireUser(request, context);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(await exportAccountCsv(getApp(context).db, user.id), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="my-data-${day}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
