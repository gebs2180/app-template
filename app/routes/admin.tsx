/**
 * Owner only: usage counts always; invite codes while sign-up is by invite; how the landing page is doing and who is on
 * the waitlist while the waitlist is on; "Choose plan" clicks by day and plan while the price click is on.
 */
import { eq } from "drizzle-orm";
import { useState } from "react";
import { data, Form, useNavigation } from "react-router";
import { z } from "zod";

import { FormAlert } from "~/components/form-alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { waitlist } from "~/db/schema";
import { listWaitlist, requireAdmin, statsBySource } from "~/lib/admin.server";
import { getApp } from "~/lib/app-context.server";
import { formText } from "~/lib/forms";
import {
  createInvite,
  inviteLink,
  inviteStatus,
  listInvites,
  SHOWN_INVITES,
  NewInviteInput,
  revokeInvite,
} from "~/lib/invites.server";
import { INVITE_LIMITS } from "~/lib/invites";
import { log } from "~/lib/log.server";
import { formatMonthly } from "~/lib/price-click";
import { priceClickPlanTotals, priceClickTotals } from "~/lib/price-click.server";
import { site } from "~/lib/site";
import { usageCounts } from "~/lib/usage.server";

import type { Route } from "./+types/admin";

export function meta(_: Route.MetaArgs) {
  return [{ title: `Admin · ${site.name}` }, { name: "robots", content: "noindex" }];
}

const SHOWN_ROWS = 200;

const RowId = z.string().min(1).max(64);

export async function loader({ request, context }: Route.LoaderArgs) {
  await requireAdmin(request, context);
  const { db, config } = getApp(context);
  const [usage, waitlistData, invites, clicks] = await Promise.all([
    usageCounts(db),
    config.features.waitlist
      ? Promise.all([statsBySource(db), listWaitlist(db, SHOWN_ROWS)]).then(([stats, rows]) => ({ stats, rows }))
      : null,
    config.features.access === "invite" ? listInvites(db) : null,
    config.priceClick
      ? Promise.all([priceClickTotals(db).limit(SHOWN_ROWS), priceClickPlanTotals(db)]).then(([rows, totals]) => ({
          rows,
          totals,
        }))
      : null,
  ]);
  const now = Date.now();
  return {
    usage,
    waitlist: waitlistData,
    invites: invites?.map((row) => ({ ...row, status: inviteStatus(row, now) })) ?? null,
    invitesCapped: (invites?.length ?? 0) >= SHOWN_INVITES,
    priceClicks: clicks,
  };
}

type ActionResult =
  | { intent: "create-invite"; error: string | null; link: string | null; label?: string }
  | { intent: string | null; error: string | null; link?: undefined };

export async function action({ request, context }: Route.ActionArgs) {
  await requireAdmin(request, context);
  const { db, config } = getApp(context);
  // Other apps on sibling subdomains are "same site", so the cookie alone doesn't prove the form was ours.
  if (request.headers.get("Origin") !== config.appUrl) {
    return data<ActionResult>({ intent: null, error: "Wrong origin." }, { status: 403 });
  }
  const form = await request.formData();
  const intent = formText(form, "intent");
  const notFound = data<ActionResult>({ intent, error: "Not available." }, { status: 404 });

  switch (intent) {
    case "delete": {
      if (!config.features.waitlist) return notFound;
      const id = RowId.safeParse(formText(form, "id"));
      if (!id.success) return data<ActionResult>({ intent, error: "Unknown row." }, { status: 400 });
      await db.delete(waitlist).where(eq(waitlist.id, id.data));
      log.info("waitlist.deleted");
      return { intent, error: null } satisfies ActionResult;
    }
    case "create-invite": {
      if (config.features.access !== "invite") return notFound;
      const parsed = NewInviteInput.safeParse({
        label: formText(form, "label"),
        maxUses: formText(form, "maxUses"),
        days: formText(form, "days"),
      });
      if (!parsed.success) {
        const error = parsed.error.issues[0]?.message ?? "Check the fields.";
        return data<ActionResult>({ intent, error, link: null }, { status: 400 });
      }
      const { id, code } = await createInvite(db, parsed.data);
      log.info("invite.created", { inviteId: id, maxUses: parsed.data.maxUses, days: parsed.data.days });
      return {
        intent,
        error: null,
        link: inviteLink(config.appUrl, code),
        label: parsed.data.label,
      } satisfies ActionResult;
    }
    case "revoke-invite": {
      if (config.features.access !== "invite") return notFound;
      const id = RowId.safeParse(formText(form, "id"));
      if (!id.success) return data<ActionResult>({ intent, error: "Unknown invite." }, { status: 400 });
      await revokeInvite(db, id.data);
      log.info("invite.revoked", { inviteId: id.data });
      return { intent, error: null } satisfies ActionResult;
    }
    default:
      return data<ActionResult>({ intent, error: "Unknown action." }, { status: 400 });
  }
}

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function rate(signups: number, views: number): string {
  return views === 0 ? "–" : `${((signups / views) * 100).toFixed(1)}%`;
}

export default function Admin({ loaderData, actionData }: Route.ComponentProps) {
  return (
    <div className="flex flex-col gap-8 py-8 sm:py-12">
      <header className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">Admin</h1>
        <p className="max-w-2xl text-muted-foreground">Only the owner sees this page.</p>
      </header>
      <Usage usage={loaderData.usage} />
      {loaderData.invites ? (
        <Invites invites={loaderData.invites} capped={loaderData.invitesCapped} actionData={actionData} />
      ) : null}
      {loaderData.priceClicks ? <PriceClicks {...loaderData.priceClicks} /> : null}
      {loaderData.waitlist ? <Waitlist stats={loaderData.waitlist.stats} rows={loaderData.waitlist.rows} /> : null}
    </div>
  );
}

type LoaderData = Route.ComponentProps["loaderData"];

/** "Choose plan" clicks: each visitor once per plan and UTC day. Counts only. */
function PriceClicks({ rows, totals }: NonNullable<LoaderData["priceClicks"]>) {
  const cell = "px-3 py-2 text-left";
  return (
    <section className="flex flex-col gap-4" aria-labelledby="price-clicks-heading">
      <div className="flex flex-col gap-1">
        <h2 id="price-clicks-heading" className="text-xl font-semibold">
          Price clicks
        </h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          &ldquo;Choose plan&rdquo; on the home page, each visitor counted once per plan and UTC day. Bots, floods and
          signed-in visits aren&apos;t counted. The dialog after a click says nothing is for sale yet and nothing was
          charged.
          {totals.length > 0
            ? ` Totals, all days: ${totals.map((row) => `${row.plan} at ${formatMonthly(row.monthlyCents)}, ${row.clicks}`).join("; ")}.`
            : null}
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">No clicks yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={`${cell} font-medium`}>
                  Day (UTC)
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Plan
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Price a month
                </th>
                <th scope="col" className={`${cell} text-right font-medium`}>
                  Clicks
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.day}|${row.plan}|${row.monthlyCents}`} className="border-b border-border last:border-0">
                  <td className={`${cell} tabular-nums`}>{row.day}</td>
                  <td className={`${cell} break-words`}>{row.plan}</td>
                  <td className={`${cell} tabular-nums`}>{formatMonthly(row.monthlyCents)}</td>
                  <td className={`${cell} text-right tabular-nums`}>{row.clicks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Counts only: nothing here names a user or shows what they stored. */
function Usage({ usage }: { usage: LoaderData["usage"] }) {
  const cell = "px-3 py-2 text-right tabular-nums";
  const head = "px-3 py-2 text-left font-medium";
  const figures = [
    { label: "Accounts", value: usage.accounts },
    { label: "Confirmed", value: usage.confirmedAccounts },
    { label: "Active today", value: usage.activeToday },
    { label: "Active in the last 7 days", value: usage.activeLast7Days },
    { label: "Active in the last 30 days", value: usage.activeLast30Days },
    { label: "Active days, all accounts", value: usage.totalActiveDays },
  ];
  return (
    <section className="flex flex-col gap-4" aria-labelledby="usage-heading">
      <div className="flex flex-col gap-1">
        <h2 id="usage-heading" className="text-xl font-semibold">
          Use
        </h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Counts only. An active day is a day (UTC) on which an account loaded a page signed in, your own included.
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {figures.map(({ label, value }) => (
          <div key={label} className="flex flex-col gap-1 rounded-lg border border-border bg-card p-4">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm">
            <caption className="px-3 pt-3 text-left font-semibold">Accounts by active days</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={head}>
                  Active days
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Accounts
                </th>
              </tr>
            </thead>
            <tbody>
              {usage.activeDays.map((row) => (
                <tr key={row.label} className="border-b border-border last:border-0">
                  <th scope="row" className={`${head} tabular-nums`}>
                    {row.label}
                  </th>
                  <td className={cell}>{row.accounts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm">
            <caption className="px-3 pt-3 text-left font-semibold">Rows per table</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={head}>
                  Table
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Rows
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Accounts with rows
                </th>
              </tr>
            </thead>
            <tbody>
              {usage.tables.map((row) => (
                <tr key={row.table} className="border-b border-border last:border-0">
                  <th scope="row" className={`${head} font-mono`}>
                    {row.table}
                  </th>
                  <td className={cell}>{row.rows}</td>
                  <td className={cell}>{row.accounts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function Invites({
  invites,
  capped,
  actionData,
}: {
  invites: NonNullable<LoaderData["invites"]>;
  capped: boolean;
  actionData: Route.ComponentProps["actionData"];
}) {
  const navigation = useNavigation();
  const creating = navigation.state !== "idle" && navigation.formData?.get("intent") === "create-invite";
  const created = actionData?.intent === "create-invite" ? actionData : null;
  const cell = "px-3 py-2 text-left";
  return (
    <section className="flex flex-col gap-4" aria-labelledby="invites-heading">
      <div className="flex flex-col gap-1">
        <h2 id="invites-heading" className="text-xl font-semibold">
          Invites
        </h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Sign-up is by invite. Make a link for each person or group you invite. The link is shown once: copy it now. A
          use counts when someone signs up with it, before they confirm their email.
        </p>
      </div>

      {created?.link ? (
        <FormAlert tone="success" title={`Invite link for ${created.label ?? "your invite"}`}>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Input
              aria-label="Invite link"
              readOnly
              value={created.link}
              className="min-w-0 flex-1 font-mono text-sm"
              onFocus={(event) => event.currentTarget.select()}
            />
            <CopyButton text={created.link} />
          </div>
        </FormAlert>
      ) : null}

      <Form method="post" className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
        <input type="hidden" name="intent" value="create-invite" />
        {created?.error ? <FormAlert tone="error" title={created.error} /> : null}
        <FieldGroup className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
          <Field>
            <FieldLabel htmlFor="invite-label">Who it&apos;s for</FieldLabel>
            <Input id="invite-label" name="label" required maxLength={INVITE_LIMITS.labelMax} autoComplete="off" />
          </Field>
          <Field>
            <FieldLabel htmlFor="invite-uses">Accounts it can create</FieldLabel>
            <Input
              id="invite-uses"
              name="maxUses"
              type="number"
              inputMode="numeric"
              min={1}
              max={INVITE_LIMITS.maxUsesMax}
              defaultValue={INVITE_LIMITS.defaultUses}
              required
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="invite-days">Days it works</FieldLabel>
            <Input
              id="invite-days"
              name="days"
              type="number"
              inputMode="numeric"
              min={1}
              max={INVITE_LIMITS.daysMax}
              defaultValue={INVITE_LIMITS.defaultDays}
              required
            />
          </Field>
        </FieldGroup>
        <Button type="submit" className="self-start" disabled={creating}>
          {creating ? "Making the link…" : "Make an invite link"}
        </Button>
      </Form>

      {invites.length === 0 ? (
        <p className="text-muted-foreground">No invites yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={`${cell} font-medium`}>
                  For
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Code starts
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Used
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Works until
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  Status
                </th>
                <th scope="col" className={`${cell} font-medium`}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {invites.map((row) => (
                <tr key={row.id} className="border-b border-border last:border-0">
                  <th scope="row" className={`${cell} font-medium break-all`}>
                    {row.label}
                  </th>
                  <td className={`${cell} font-mono`}>{row.hint}…</td>
                  <td className={`${cell} tabular-nums`}>
                    {row.uses} of {row.maxUses}
                  </td>
                  <td className={cell}>{dateFormat.format(row.expiresAt)} UTC</td>
                  <td className={cell}>
                    <Badge variant={row.status === "active" ? "default" : "outline"}>{row.status}</Badge>
                  </td>
                  <td className={cell}>
                    {row.status === "active" ? (
                      <Form
                        method="post"
                        onSubmit={(event) => {
                          if (!window.confirm(`Revoke the invite for ${row.label}?`)) event.preventDefault();
                        }}
                      >
                        <input type="hidden" name="intent" value="revoke-invite" />
                        <input type="hidden" name="id" value={row.id} />
                        <Button
                          type="submit"
                          variant="outline"
                          size="sm"
                          aria-label={`Revoke the invite for ${row.label}`}
                        >
                          Revoke
                        </Button>
                      </Form>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {capped ? <p className="text-sm text-muted-foreground">Showing the newest {invites.length} invites.</p> : null}
    </section>
  );
}

function Waitlist({
  stats,
  rows,
}: {
  stats: NonNullable<LoaderData["waitlist"]>["stats"];
  rows: NonNullable<LoaderData["waitlist"]>["rows"];
}) {
  const views = stats.reduce((total, row) => total + row.views, 0);
  const signups = stats.reduce((total, row) => total + row.signups, 0);
  const cell = "px-3 py-2 text-right tabular-nums";
  return (
    <>
      <p className="max-w-2xl text-muted-foreground">
        Views are home page loads, not unique visitors. Bots, prefetches and your own signed-in visits aren&apos;t
        counted.
      </p>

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
    </>
  );
}

/** Copies the invite link, for pasting into an outreach follow-up. The field beside it can be selected by hand too. */
function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          // Only in a secure context (https or localhost); otherwise say so, and the field can be copied by hand.
          if (typeof navigator.clipboard?.writeText !== "function") return setState("failed");
          navigator.clipboard.writeText(text).then(
            () => setState("copied"),
            () => setState("failed"),
          );
        }}
      >
        {state === "copied" ? "Copied" : "Copy link"}
      </Button>
      <span role="status" className="sr-only">
        {state === "copied"
          ? "Invite link copied."
          : state === "failed"
            ? "Couldn't copy: select the link and copy it."
            : ""}
      </span>
    </>
  );
}
