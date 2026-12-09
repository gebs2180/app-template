/** Owner only: how the landing page is doing, and who is on the waitlist. */
import { eq } from "drizzle-orm";
import { data, Form } from "react-router";
import { z } from "zod";

import { Button } from "~/components/ui/button";
import { waitlist } from "~/db/schema";
import { listWaitlist, requireAdmin, statsBySource } from "~/lib/admin.server";
import { getApp } from "~/lib/app-context.server";
import { formText } from "~/lib/forms";
import { log } from "~/lib/log.server";
import { site } from "~/lib/site";

import type { Route } from "./+types/admin";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Admin · ${site.name}` }, { name: "robots", content: "noindex" }];
}

const SHOWN_ROWS = 200;

const DeleteInput = z.object({ intent: z.literal("delete"), id: z.string().min(1).max(64) });

export async function loader({ request, context }: Route.LoaderArgs) {
  await requireAdmin(request, context);
  const { db } = getApp(context);
  const [stats, rows] = await Promise.all([statsBySource(db), listWaitlist(db, SHOWN_ROWS)]);
  return { stats, rows };
}

export async function action({ request, context }: Route.ActionArgs) {
  await requireAdmin(request, context);
  const { db, config } = getApp(context);
  // Other apps on sibling subdomains are "same site", so the cookie alone doesn't prove the form was ours.
  if (request.headers.get("Origin") !== config.appUrl) return data({ error: "Wrong origin." }, { status: 403 });
  const form = await request.formData();
  const parsed = DeleteInput.safeParse({ intent: formText(form, "intent"), id: formText(form, "id") });
  if (!parsed.success) return data({ error: "Unknown action." }, { status: 400 });
  await db.delete(waitlist).where(eq(waitlist.id, parsed.data.id));
  log.info("waitlist.deleted");
  return { error: null };
}

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function rate(signups: number, views: number): string {
  return views === 0 ? "–" : `${((signups / views) * 100).toFixed(1)}%`;
}

export default function Admin({ loaderData }: Route.ComponentProps) {
  const { stats, rows } = loaderData;
  const views = stats.reduce((total, row) => total + row.views, 0);
  const signups = stats.reduce((total, row) => total + row.signups, 0);
  const cell = "px-3 py-2 text-right tabular-nums";
  return (
    <div className="flex flex-col gap-8 py-8 sm:py-12">
      <header className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">Waitlist admin</h1>
        <p className="max-w-2xl text-muted-foreground">
          Views are home page loads, not unique visitors. Bots, prefetches and your own signed-in visits aren&apos;t
          counted.
        </p>
      </header>

      <section className="flex flex-col gap-3" aria-labelledby="sources-heading">
        <h2 id="sources-heading" className="text-xl font-semibold">
          By source
        </h2>
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  Source
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Views
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Signups
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Rate
                </th>
              </tr>
            </thead>
            <tbody>
              {[...stats, { source: "Total", views, signups }].map((row) => (
                <tr key={row.source} className="border-b border-border last:border-0">
                  <th scope="row" className="px-3 py-2 text-left font-medium">
                    {row.source}
                  </th>
                  <td className={cell}>{row.views}</td>
                  <td className={cell}>{row.signups}</td>
                  <td className={cell}>{rate(row.signups, row.views)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="rows-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="rows-heading" className="text-xl font-semibold">
            Waitlist ({signups})
          </h2>
          <Button asChild variant="outline">
            <a href="/admin/waitlist.csv" download>
              Download CSV
            </a>
          </Button>
        </div>
        {rows.length === 0 ? (
          <p className="text-muted-foreground">Nobody yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="flex min-w-0 flex-col gap-1 text-sm">
                  <p className="font-semibold break-all">{row.email}</p>
                  <p className="text-muted-foreground">
                    {[row.name, row.utmSource, `${dateFormat.format(row.createdAt)} UTC`].filter(Boolean).join(" · ")}
                  </p>
                  {row.answer ? <p className="whitespace-pre-line">{row.answer}</p> : null}
                </div>
                <Form
                  method="post"
                  onSubmit={(event) => {
                    if (!window.confirm(`Delete ${row.email} for good?`)) event.preventDefault();
                  }}
                >
                  <input type="hidden" name="intent" value="delete" />
                  <input type="hidden" name="id" value={row.id} />
                  <Button type="submit" variant="destructive" size="sm" aria-label={`Delete ${row.email}`}>
                    Delete
                  </Button>
                </Form>
              </li>
            ))}
          </ul>
        )}
        {signups > rows.length ? (
          <p className="text-sm text-muted-foreground">Showing the newest {rows.length}. The CSV has every row.</p>
        ) : null}
      </section>
    </div>
  );
}
