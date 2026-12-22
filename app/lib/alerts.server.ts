/**
 * Operations alerts by email, sent like the app's other mail, to the addresses in ADMIN_EMAILS (`alertEmails`).
 *
 * - `reportFailure`: a server error on a request (from `reportError`), a failed email send, or a failed cron job.
 *   Every failure is recorded in `ops_failure`; an email goes out at most once an hour per source and key.
 * - The email counter (`withEmailMonitoring`): counts this app's sends per UTC day in `email_send_count` and warns
 *   once a day when the count reaches EMAIL_DAILY_ALERT_AT. The shared mail Worker sends at most 50 a day for one
 *   app (preview and production together) and 90 for all of them, and a refused send is not retried.
 * - `sendDailySummary`: once a day from the cron (workers/scheduled.ts): the last 24 hours' failures, emails sent,
 *   new accounts and waitlist joins. Sent every day, so a missing summary means the cron or the Worker stopped.
 *
 * What an alert holds: where it failed (a route such as "POST /sign-up", a cron schedule), the error's class (with
 * the mail Worker's status and reason) and the time. Never a user's address or an error message, which could quote one.
 *
 * These go out through the mail Worker too, so they can't report it being down, over a limit or left with a refused
 * key, or this Worker failing to start. Those show in Sentry (SENTRY_DSN) and the outside health check; see
 * docs/ops/monitoring.md.
 */
import { and, count, eq, gte, lt, lte, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import type { Database } from "../db/client.server";
import { emailSendCount, opsFailure, user, waitlist } from "../db/schema";
import type { AppConfig } from "./config.server";
import { type EmailContent, escapeHtml } from "./emails";
import { EmailSendError, type Mailer } from "./email.server";
import { log, serializeError } from "./log.server";
import { site } from "./site";

/** Labels for the template's failure sources. An app adds its own job steps here. */
const SOURCE_LABEL: Record<string, string> = {
  request: "Server error on a page or API call",
  email: "Email send",
  cron: "Scheduled job",
};

/** What a person can do about each source. */
const SOURCE_HINT: Record<string, string> = {
  request:
    "Visitors got an error page. Look up the route in Workers Logs (event error.unhandled) or Sentry; if it started at a deploy, roll back.",
  email:
    "A user didn't get an email (sign-up link, password reset). The reason follows the status: app_limit or total_limit means the day's emails are used up until midnight UTC, key_refused means Resend no longer accepts the lab's key, so no app can send. See docs/ops/runbook.md.",
  cron: "The scheduled job failed before it finished. It runs again at its next time.",
};

/** Failures closer together than this, for the same source and key, are recorded but not emailed again. */
export const ALERT_EVERY_MS = 60 * 60 * 1000;
/** Failure records older than this are deleted by the daily summary. */
export const FAILURE_RETENTION_DAYS = 7;
/** Daily email counts older than this are deleted by the daily summary. */
export const EMAIL_COUNT_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AlertContext {
  db: Database;
  /** The plain mailer (not the counting one), so an alert about email can't set off another. */
  mailer: Mailer;
  config: Pick<AppConfig, "alertEmails" | "appEnv" | "appUrl" | "emailDailyAlertAt">;
}

/** "HTTP 429 app_limit": the status, and the mail Worker's reason when there is one. */
function sendStatus(error: EmailSendError): string {
  return error.code ? `HTTP ${error.status} ${error.code}` : `HTTP ${error.status}`;
}

/** The error's class, never its message: a message can quote an address. */
export function errorClass(error: unknown): string {
  if (error instanceof EmailSendError) return `${error.name} (${sendStatus(error)})`;
  if (error instanceof Response) return `Response (HTTP ${error.status})`;
  if (error instanceof Error) return error.name || "Error";
  return typeof error;
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function render(heading: string, lines: string[]): EmailContent {
  const text = `${[heading, ...lines].join("\n\n")}\n`;
  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5">
    <h1 style="margin:0 0 16px;font-size:20px">${escapeHtml(heading)}</h1>
    ${lines.map((line) => `<p style="margin:0 0 12px;white-space:pre-line">${escapeHtml(line)}</p>`).join("\n    ")}
  </body>
</html>`;
  return { subject: heading, text, html };
}

function subject(app: AlertContext, what: string): string {
  return `[${site.name} ${app.config.appEnv}] ${what}`;
}

/** Adds one send to today's count and returns the new count. */
export async function recordEmailSent(db: Database, now = Date.now()): Promise<number> {
  const [row] = await db
    .insert(emailSendCount)
    .values({ day: utcDay(now), sent: 1 })
    .onConflictDoUpdate({ target: emailSendCount.day, set: { sent: sql`${emailSendCount.sent} + 1` } })
    .returning({ sent: emailSendCount.sent });
  return row?.sent ?? 0;
}

/** Sends to each alert address on its own, so one refused address doesn't stop the rest. True if any send worked. */
async function sendToAlertEmails(app: AlertContext, content: EmailContent, idempotencyKey: string): Promise<boolean> {
  let delivered = false;
  for (const to of app.config.alertEmails) {
    try {
      await app.mailer.send({ to, ...content, idempotencyKey: `${idempotencyKey}-${to}` });
      delivered = true;
      await recordEmailSent(app.db).catch((error: unknown) => {
        log.error("email.count_failed", { error: serializeError(error) });
      });
    } catch (error) {
      log.error("alert.send_failed", { error: serializeError(error) });
    }
  }
  return delivered;
}

/**
 * Records a failure and emails the alert addresses: at most once an hour per source and key, MAX_ALERTS_PER_HOUR an
 * hour in all and MAX_ALERT_EMAILS_PER_DAY a day, so distinct failures (or someone varying a broken route's path)
 * can't use up the day's emails. Never throws: an alert that can't be recorded or sent is logged, and
 * the caller carries on.
 */
export async function reportFailure(
  app: AlertContext,
  failure: { source: string; key: string; error: unknown },
  now = Date.now(),
): Promise<{ emailed: boolean }> {
  const { source } = failure;
  const key = failure.key.slice(0, 200);
  const cls = errorClass(failure.error);
  try {
    const [row] = await app.db
      .insert(opsFailure)
      .values({ source, key, errorClass: cls, alerted: false, createdAt: new Date(now) })
      .returning({ id: opsFailure.id });
    if (!row || app.config.alertEmails.length === 0) return { emailed: false };
    const perDay = Math.max(1, Math.floor(MAX_ALERT_EMAILS_PER_DAY / app.config.alertEmails.length));
    if (!(await claimAlert(app.db, row.id, { source, key }, perDay, now))) return { emailed: false };

    const label = SOURCE_LABEL[source] ?? source;
    const content = render(subject(app, `Failed: ${label}`), [
      `What: ${label}`,
      `Where: ${key}`,
      `Error: ${cls}`,
      `When: ${new Date(now).toISOString()}`,
      SOURCE_HINT[source] ?? "",
      "More failures of this kind in the next hour are counted in the daily summary, not emailed. Workers Logs have the details (event error.unhandled, email.*, cron.*).",
      app.config.appUrl,
    ]);
    if (!(await sendToAlertEmails(app, content, `alert-${row.id}`))) {
      // Released, so a failed alert doesn't silence the next hour.
      await app.db.update(opsFailure).set({ alerted: false }).where(eq(opsFailure.id, row.id));
      return { emailed: false };
    }
    log.info("alert.sent", { source, key });
    return { emailed: true };
  } catch (error) {
    log.error("alert.failed", { source, key, error: serializeError(error) });
    return { emailed: false };
  }
}

/** Failures emailed in any hour, across every source and key. Further failures are recorded and summarized. */
export const MAX_ALERTS_PER_HOUR = 10;

/**
 * Failure emails in one UTC day, counting each alert address. The mail Worker sends at most 50 a day for one app,
 * preview and production together: 15 from each still leaves 20 for confirmations and password resets.
 */
export const MAX_ALERT_EMAILS_PER_DAY = 15;

/**
 * Marks the failure as the one to email, in a single statement so concurrent failures can't both claim it: only when
 * no other failure of this source and key was emailed in the last hour, fewer than MAX_ALERTS_PER_HOUR were in all, and
 * fewer than `perDay` were since midnight UTC.
 */
async function claimAlert(
  db: Database,
  id: string,
  { source, key }: { source: string; key: string },
  perDay: number,
  now: number,
): Promise<boolean> {
  const since = new Date(now - ALERT_EVERY_MS);
  const midnight = new Date(utcDay(now));
  const until = new Date(now);
  const sameKey = alias(opsFailure, "same_key");
  const anyKey = alias(opsFailure, "any_key");
  const emailedSince = (from: Date) =>
    sql`(${db
      .select({ n: count() })
      .from(anyKey)
      .where(and(eq(anyKey.alerted, true), gte(anyKey.createdAt, from), lte(anyKey.createdAt, until)))})`;
  const claimed = await db
    .update(opsFailure)
    .set({ alerted: true })
    .where(
      and(
        eq(opsFailure.id, id),
        notExists(
          db
            .select({ id: sameKey.id })
            .from(sameKey)
            .where(
              and(
                eq(sameKey.source, source),
                eq(sameKey.key, key),
                eq(sameKey.alerted, true),
                gte(sameKey.createdAt, since),
                lte(sameKey.createdAt, until),
              ),
            ),
        ),
        lt(emailedSince(since), MAX_ALERTS_PER_HOUR),
        lt(emailedSince(midnight), perDay),
      ),
    )
    .returning({ id: opsFailure.id });
  if (claimed.length === 0) log.info("alert.throttled", { source, key });
  return claimed.length > 0;
}

/** The quota warning, once per UTC day: claimed atomically, so two sends crossing the line together warn once. */
async function warnIfOverQuota(app: AlertContext, sent: number, now: number): Promise<void> {
  if (sent < app.config.emailDailyAlertAt) return;
  const day = utcDay(now);
  const claimed = await app.db
    .update(emailSendCount)
    .set({ warned: true })
    .where(and(eq(emailSendCount.day, day), eq(emailSendCount.warned, false)))
    .returning({ day: emailSendCount.day });
  if (claimed.length === 0) return;
  log.warn("email.daily_threshold", { sent, threshold: app.config.emailDailyAlertAt });
  const content = render(subject(app, `Email warning: ${sent} sent today`), [
    `${site.name} has sent ${sent} emails since midnight UTC (${day}). The warning line is EMAIL_DAILY_ALERT_AT = ${app.config.emailDailyAlertAt}.`,
    "The lab's mail Worker sends at most 50 emails a day for one app, preview and production together, and 90 for all apps. Past either limit, sends fail with HTTP 429 and are not retried: this app's confirmation and password-reset mail stops until midnight UTC, and so do these alerts.",
    "If it's a spike from a script on a public form, see the abuse section of docs/ops/runbook.md.",
    app.config.appUrl,
  ]);
  await sendToAlertEmails(app, content, `email-quota-${day}`);
}

/**
 * The mailer request code uses: counts every successful send and warns at the threshold, and reports a failed send
 * as an `email` failure before passing the error on. Counting and alerting never fail a send.
 */
export function withEmailMonitoring(app: AlertContext): Mailer {
  return {
    async send(message) {
      try {
        await app.mailer.send(message);
      } catch (error) {
        const status = error instanceof EmailSendError ? sendStatus(error) : errorClass(error);
        await reportFailure(app, { source: "email", key: status, error });
        throw error;
      }
      try {
        const now = Date.now();
        await warnIfOverQuota(app, await recordEmailSent(app.db, now), now);
      } catch (error) {
        log.error("email.count_failed", { error: serializeError(error) });
      }
    },
  };
}

export interface DailySummary {
  failures: { source: string; failures: number }[];
  emailsSentToday: number;
  emailsSentYesterday: number;
  newAccounts: number;
  waitlistJoins: number;
}

/** The last 24 hours' figures. Counts only: no addresses or names. */
export async function dailySummary(db: Database, now = Date.now()): Promise<DailySummary> {
  const since = new Date(now - DAY_MS);
  const until = new Date(now);
  const failures = await db
    .select({ source: opsFailure.source, failures: count() })
    .from(opsFailure)
    .where(and(gte(opsFailure.createdAt, since), lt(opsFailure.createdAt, until)))
    .groupBy(opsFailure.source);
  const sends = await db
    .select({ day: emailSendCount.day, sent: emailSendCount.sent })
    .from(emailSendCount)
    .where(gte(emailSendCount.day, utcDay(now - DAY_MS)));
  const sentOn = (day: string) => sends.find((row) => row.day === day)?.sent ?? 0;
  const [accounts] = await db
    .select({ n: count() })
    .from(user)
    .where(and(gte(user.createdAt, since), lt(user.createdAt, until)));
  const [joins] = await db
    .select({ n: count() })
    .from(waitlist)
    .where(and(gte(waitlist.createdAt, since), lt(waitlist.createdAt, until)));
  return {
    failures,
    emailsSentToday: sentOn(utcDay(now)),
    emailsSentYesterday: sentOn(utcDay(now - DAY_MS)),
    newAccounts: accounts?.n ?? 0,
    waitlistJoins: joins?.n ?? 0,
  };
}

export function dailySummaryEmail(summary: DailySummary, app: Pick<AlertContext, "config">): EmailContent {
  const failed = summary.failures.reduce((total, row) => total + row.failures, 0);
  const headline = `${failed} ${failed === 1 ? "failure" : "failures"}, ${summary.newAccounts} new ${summary.newAccounts === 1 ? "account" : "accounts"}`;
  return render(`[${site.name} ${app.config.appEnv}] Daily summary: ${headline}`, [
    `Last 24 hours: ${headline}, ${summary.waitlistJoins} waitlist ${summary.waitlistJoins === 1 ? "join" : "joins"}.`,
    summary.failures.length > 0
      ? `Failures:\n${summary.failures.map((f) => `- ${SOURCE_LABEL[f.source] ?? f.source}: ${f.failures}`).join("\n")}`
      : "Failures: none.",
    `Emails sent by this app: ${summary.emailsSentYesterday} yesterday, ${summary.emailsSentToday} so far today (UTC). Warning line: ${app.config.emailDailyAlertAt} a day.`,
    "This summary is sent every day. If one doesn't arrive, the Worker or its cron has stopped: check /healthz and the Workers dashboard.",
    app.config.appUrl,
  ]);
}

/** The daily email to the alert addresses, then deletes old failure and count records. Never throws. */
export async function sendDailySummary(app: AlertContext, now = Date.now()): Promise<{ sent: boolean }> {
  try {
    const summary = await dailySummary(app.db, now);
    const sent = await sendToAlertEmails(app, dailySummaryEmail(summary, app), `daily-${utcDay(now)}`);
    await app.db.delete(opsFailure).where(lt(opsFailure.createdAt, new Date(now - FAILURE_RETENTION_DAYS * DAY_MS)));
    await app.db
      .delete(emailSendCount)
      .where(lt(emailSendCount.day, utcDay(now - EMAIL_COUNT_RETENTION_DAYS * DAY_MS)));
    log.info("alert.daily_summary", { failures: summary.failures.length, sent });
    return { sent };
  } catch (error) {
    log.error("alert.daily_summary_failed", { error: serializeError(error) });
    return { sent: false };
  }
}
