/**
 * The owner-only pages. Every loader AND action under /admin calls `requireAdmin`: the landing-page stack is on
 * (WAITLIST_ENABLED), and the visitor is signed in with a confirmed address that is listed in ADMIN_EMAILS.
 */
import { count, desc, sum } from "drizzle-orm";
import { data, type RouterContextProvider } from "react-router";

import type { Database } from "../db/client.server";
import { pageView, waitlist } from "../db/schema";
import { getApp } from "./app-context.server";
import { requireUser, type SessionUser } from "./auth.server";
import type { AppConfig } from "./config.server";
import { TRAFFIC_SOURCES } from "./traffic";

export function isAdmin(config: AppConfig, user: Pick<SessionUser, "email" | "emailVerified">): boolean {
  return config.features.waitlist && user.emailVerified && config.adminEmails.includes(user.email.toLowerCase());
}

/** The signed-in owner. Anonymous visitors are sent to sign in; anyone else is told the page doesn't exist. */
export async function requireAdmin(request: Request, context: Readonly<RouterContextProvider>) {
  const session = await requireUser(request, context);
  if (!isAdmin(getApp(context).config, session.user)) {
    throw data(null, { status: 404 });
  }
  return session;
}

export async function statsBySource(db: Database) {
  const [views, signups] = await Promise.all([
    db
      .select({ source: pageView.utmSource, total: sum(pageView.views) })
      .from(pageView)
      .groupBy(pageView.utmSource),
    db.select({ source: waitlist.utmSource, total: count() }).from(waitlist).groupBy(waitlist.utmSource),
  ]);
  return TRAFFIC_SOURCES.map((source) => ({
    source,
    views: Number(views.find((row) => row.source === source)?.total ?? 0),
    signups: signups.find((row) => row.source === source)?.total ?? 0,
  }));
}

export function listWaitlist(db: Database, limit?: number) {
  const query = db.select().from(waitlist).orderBy(desc(waitlist.createdAt));
  return limit === undefined ? query : query.limit(limit);
}

/** One CSV cell. A leading quote stops spreadsheets from running a visitor's text as a formula. */
export function csvCell(value: string): string {
  const safe = /^\s*[=+\-@]|^[\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export const WAITLIST_CSV_HEADER = ["joined_at_utc", "email", "name", "answer", "source"] as const;

export function waitlistCsv(rows: Awaited<ReturnType<typeof listWaitlist>>): string {
  const lines = [
    WAITLIST_CSV_HEADER,
    ...rows.map((row) => [row.createdAt.toISOString(), row.email, row.name ?? "", row.answer ?? "", row.utmSource]),
  ];
  // The byte order mark makes Excel read the file as UTF-8.
  return `\uFEFF${lines.map((cells) => cells.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
