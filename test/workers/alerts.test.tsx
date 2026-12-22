import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MaintenanceBanner, SupportLink } from "~/components/site-notices";
import { createDb } from "~/db/client.server";
import { emailSendCount, opsFailure } from "~/db/schema";
import {
  ALERT_EVERY_MS,
  type AlertContext,
  MAX_ALERT_EMAILS_PER_DAY,
  MAX_ALERTS_PER_HOUR,
  dailySummary,
  recordEmailSent,
  reportFailure,
  sendDailySummary,
  withEmailMonitoring,
} from "~/lib/alerts.server";
import { parseConfig } from "~/lib/config.server";
import { createMailer, EmailSendError, type EmailMessage, type Mailer } from "~/lib/email.server";
import type { MailMessage } from "~/lib/mail-binding";
import { routeKey } from "~/lib/observability.server";
import { site } from "~/lib/site";
import { loader as rootLoader } from "~/root";

import { createFetchHandler } from "../../workers/handler";
import { scheduled } from "../../workers/scheduled";
import { APP_URL, createAppContext, get, routeArgs, testEnv } from "./helpers";

afterEach(() => {
  vi.restoreAllMocks();
});

function quietConsole() {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
}

/** A mailer that records what it was asked to send. */
function recordingMailer(fail?: () => Error): Mailer & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    sent,
    send(message) {
      if (fail) return Promise.reject(fail());
      sent.push(message);
      return Promise.resolve();
    },
  };
}

const db = createDb(env.DB);

function alertContext(mailer: Mailer, overrides: Partial<AlertContext["config"]> = {}): AlertContext {
  return {
    db,
    mailer,
    config: {
      alertEmails: ["ops@example.test"],
      appEnv: "preview",
      appUrl: "https://app.example.test",
      emailDailyAlertAt: 3,
      ...overrides,
    },
  };
}

/** Each test uses its own day, far from the others, so counters and throttles don't meet. */
function day(n: number): number {
  return Date.UTC(2030, 0, 1) + n * 24 * 60 * 60 * 1000 + 9 * 60 * 60 * 1000;
}

describe("configuration", () => {
  const base = {
    APP_ENV: "local",
    APP_URL: "http://localhost:5173",
    EMAIL_FROM: "a@b.test",
    BETTER_AUTH_SECRET: "x".repeat(32),
  };

  it("defaults: no support address, no banner, warning at 40 sends", () => {
    const config = parseConfig(base);
    expect(config.supportEmail).toBeUndefined();
    expect(config.maintenanceBanner).toBeUndefined();
    expect(config.emailDailyAlertAt).toBe(40);
  });

  it("reads the support address, the banner and the threshold, and refuses bad values by name", () => {
    const config = parseConfig({
      ...base,
      SUPPORT_EMAIL: " Support@Autoshed.app ",
      MAINTENANCE_BANNER: "Sign-in is down until 9 PM.",
      EMAIL_DAILY_ALERT_AT: "50",
    });
    expect(config.supportEmail).toBe("support@autoshed.app");
    expect(config.maintenanceBanner).toBe("Sign-in is down until 9 PM.");
    expect(config.emailDailyAlertAt).toBe(50);

    expect(() => parseConfig({ ...base, SUPPORT_EMAIL: "two@a.test, three@a.test" })).toThrow(/SUPPORT_EMAIL/);
    // A long banner is cut, never a config error that would take every page down.
    const long = parseConfig({ ...base, MAINTENANCE_BANNER: "x".repeat(400) }).maintenanceBanner ?? "";
    expect(long).toHaveLength(300);
    expect(long.endsWith("…")).toBe(true);
    expect(() => parseConfig({ ...base, EMAIL_DAILY_ALERT_AT: "0" })).toThrow(/EMAIL_DAILY_ALERT_AT/);
  });

  it("sends alerts to ADMIN_EMAILS even with the waitlist off", () => {
    const config = parseConfig({ ...base, WAITLIST_ENABLED: "false", ADMIN_EMAILS: "Zach@Example.test" });
    // The same owner runs /admin (usage counts) and gets the alerts.
    expect(config.adminEmails).toEqual(["zach@example.test"]);
    expect(config.alertEmails).toEqual(["zach@example.test"]);
    // Validated whatever the switches: a typo must not silently drop the owner.
    expect(() => parseConfig({ ...base, WAITLIST_ENABLED: "false", ADMIN_EMAILS: "not an address, a@b.test" })).toThrow(
      /ADMIN_EMAILS/,
    );
  });
});

describe("maintenance banner and support address", () => {
  it("are off in the root loader until set, and on once set", async () => {
    const off = createAppContext();
    const offData = await rootLoader(routeArgs(get("/"), off.context));
    expect(offData).toMatchObject({ maintenanceBanner: null });

    const on = createAppContext(testEnv({ MAINTENANCE_BANNER: "Back at 9 PM.", SUPPORT_EMAIL: "help@example.test" }));
    const onData = await rootLoader(routeArgs(get("/"), on.context));
    expect(onData).toMatchObject({ maintenanceBanner: "Back at 9 PM.", supportEmail: "help@example.test" });
  });

  it("render as a status message and a mailto link, and nothing when unset", () => {
    expect(renderToString(<MaintenanceBanner message={null} />)).toBe("");
    expect(renderToString(<SupportLink email={undefined} />)).toBe("");
    const banner = renderToString(<MaintenanceBanner message={"<b>Back</b> at 9 PM."} />);
    expect(banner).toContain('role="status"');
    expect(banner).toContain("&lt;b&gt;Back&lt;/b&gt; at 9 PM.");
    expect(renderToString(<SupportLink email="help@example.test" />)).toMatch(
      /<a href="mailto:help@example.test"[^>]*>help@example.test<\/a>/,
    );
  });
});

describe("Reply-To", () => {
  const sendWith = async (SUPPORT_EMAIL: string): Promise<MailMessage | undefined> => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const sent: MailMessage[] = [];
    const MAIL = { send: (mail: MailMessage) => Promise.resolve({ ok: true, id: String(sent.push(mail)) }) };
    const config = parseConfig({
      APP_ENV: "local",
      APP_URL: "http://localhost:5173",
      EMAIL_FROM: "App <noreply@autoshed.app>",
      BETTER_AUTH_SECRET: "x".repeat(32),
      SUPPORT_EMAIL,
      MAIL,
    });
    await createMailer(config).send({ to: "user@example.test", subject: "Hi", text: "Hi", html: "<p>Hi</p>" });
    return sent[0];
  };

  it("is set on the app's mail when SUPPORT_EMAIL is", async () => {
    expect(await sendWith("support@example.test")).toMatchObject({ replyTo: "support@example.test" });
  });

  it("is left out when SUPPORT_EMAIL is empty", async () => {
    const mail = await sendWith("");
    expect(mail).toBeDefined();
    expect(mail).not.toHaveProperty("replyTo");
  });

  it("comes from the configuration", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const config = parseConfig({
      APP_ENV: "local",
      APP_URL: "http://localhost:5173",
      EMAIL_FROM: "a@b.test",
      BETTER_AUTH_SECRET: "x".repeat(32),
      SUPPORT_EMAIL: "support@autoshed.app",
    });
    await createMailer(config).send({ to: "u@example.test", subject: "s", text: "t", html: "h" });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "email.console", replyTo: "support@autoshed.app" }),
    );
  });
});

describe("failure alerts", () => {
  it("emails the alert addresses at most once an hour per source and key, and records every failure", async () => {
    quietConsole();
    const mailer = recordingMailer();
    const app = alertContext(mailer);
    const now = day(1);

    expect(await reportFailure(app, { source: "request", key: "GET /a", error: new TypeError("x") }, now)).toEqual({
      emailed: true,
    });
    expect(
      await reportFailure(app, { source: "request", key: "GET /a", error: new TypeError("x") }, now + 1000),
    ).toEqual({ emailed: false });
    // Another route is its own alert.
    expect(await reportFailure(app, { source: "request", key: "GET /b", error: new Error("x") }, now + 2000)).toEqual({
      emailed: true,
    });
    // An hour later the first route alerts again.
    expect(
      await reportFailure(app, { source: "request", key: "GET /a", error: new Error("x") }, now + ALERT_EVERY_MS + 1),
    ).toEqual({ emailed: true });

    expect(mailer.sent).toHaveLength(3);
    expect(mailer.sent[0]?.to).toBe("ops@example.test");
    expect(mailer.sent[0]?.subject).toBe(`[${site.name} preview] Failed: Server error on a page or API call`);
    expect(mailer.sent[0]?.text).toContain("Where: GET /a");
    expect(mailer.sent[0]?.text).toContain("Error: TypeError");
    const rows = await db.select().from(opsFailure).where(eq(opsFailure.key, "GET /a"));
    expect(rows).toHaveLength(3);
  });

  it("emails at most MAX_ALERTS_PER_HOUR an hour across all keys, however the path varies", async () => {
    quietConsole();
    const mailer = recordingMailer();
    const app = alertContext(mailer);
    const now = day(4);
    const results = [];
    for (let i = 0; i < MAX_ALERTS_PER_HOUR + 5; i++) {
      results.push(
        await reportFailure(app, { source: "request", key: `GET /api/auth/x${"a".repeat(i)}`, error: 1 }, now + i),
      );
    }
    expect(results.filter((result) => result.emailed)).toHaveLength(MAX_ALERTS_PER_HOUR);
    expect(mailer.sent).toHaveLength(MAX_ALERTS_PER_HOUR);
    // An hour on, alerts flow again.
    expect(
      await reportFailure(app, { source: "request", key: "GET /later", error: 1 }, now + ALERT_EVERY_MS + 100),
    ).toEqual({ emailed: true });
  });

  it.each([
    { alertEmails: ["ops@example.test"], alerts: MAX_ALERT_EMAILS_PER_DAY, start: 40 },
    {
      alertEmails: ["ops@example.test", "second@example.test"],
      alerts: Math.floor(MAX_ALERT_EMAILS_PER_DAY / 2),
      start: 42,
    },
  ])(
    "leaves most of the app's 50 emails a day for its users, with $alertEmails.length alert address(es)",
    async ({ alertEmails, alerts, start }) => {
      quietConsole();
      const mailer = recordingMailer();
      const app = alertContext(mailer, { alertEmails });
      const midnight = Date.parse(new Date(day(start)).toISOString().slice(0, 10));
      // A new path every six minutes stays under the hourly limit all day: 240 distinct failures.
      let emailed = 0;
      for (let i = 0; i < 240; i++) {
        const at = midnight + i * 6 * 60_000;
        const result = await reportFailure(
          app,
          { source: "request", key: `GET /api/auth/${start}-${i}`, error: 1 },
          at,
        );
        if (result.emailed) emailed++;
      }
      expect(emailed).toBe(alerts);
      expect(mailer.sent).toHaveLength(alerts * alertEmails.length);
      expect(MAX_ALERT_EMAILS_PER_DAY).toBeLessThanOrEqual(15);
      // The next UTC day starts again.
      expect(
        await reportFailure(app, { source: "request", key: "GET /next-day", error: 1 }, midnight + 24 * 3_600_000),
      ).toEqual({ emailed: true });
    },
  );

  it("sends one alert when failures of one route arrive together", async () => {
    quietConsole();
    const mailer = recordingMailer();
    const app = alertContext(mailer);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        reportFailure(app, { source: "request", key: "GET /together", error: 1 }, day(5) + i),
      ),
    );
    expect(results.filter((result) => result.emailed)).toHaveLength(1);
    expect(mailer.sent).toHaveLength(1);
  });

  it("never puts the error's message in the alert (it can quote an address)", async () => {
    quietConsole();
    const mailer = recordingMailer();
    await reportFailure(
      alertContext(mailer),
      {
        source: "email",
        key: "HTTP 422",
        error: new EmailSendError("Resend responded 422: bad jane@example.test", 422),
      },
      day(2),
    );
    expect(mailer.sent[0]?.text).toContain("EmailSendError (HTTP 422)");
    expect(JSON.stringify(mailer.sent)).not.toContain("jane");
  });

  it("records without emailing when there are no alert addresses, and never throws", async () => {
    quietConsole();
    const mailer = recordingMailer();
    expect(
      await reportFailure(
        alertContext(mailer, { alertEmails: [] }),
        { source: "cron", key: "0 8 * * *", error: 1 },
        day(3),
      ),
    ).toEqual({ emailed: false });
    expect(mailer.sent).toHaveLength(0);

    const failing = recordingMailer(() => new Error("Resend down"));
    expect(await reportFailure(alertContext(failing), { source: "cron", key: "k", error: 1 }, day(3))).toEqual({
      emailed: false,
    });
    // A failed alert doesn't silence the next one.
    const working = recordingMailer();
    expect(await reportFailure(alertContext(working), { source: "cron", key: "k", error: 1 }, day(3) + 1000)).toEqual({
      emailed: true,
    });
  });

  it("raises one for a server error on a request, keyed by route without ids", async () => {
    quietConsole();
    const handler = createFetchHandler(() => Promise.reject(new Error("boom")));
    const ctx = createExecutionContext();
    const response = await handler(new Request(`${APP_URL}/notes/0b6f3c9a-1234/edit?x=1`), testEnv(), ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(500);
    const rows = await db.select().from(opsFailure).where(eq(opsFailure.source, "request"));
    expect(rows.map((row) => row.key)).toContain("GET /notes/:id/edit");
  });

  it("builds route keys without ids, addresses or query strings", () => {
    expect(routeKey("post", "/sign-up")).toBe("POST /sign-up");
    expect(routeKey("GET", "/")).toBe("GET /");
    expect(routeKey("GET", "/admin/waitlist/jane@example.test")).toBe("GET /admin/waitlist/:id");
    expect(routeKey("GET", "/api/auth/reset-password/[redacted]")).toBe("GET /api/auth/reset-password/[redacted]");
  });
});

describe("email counter", () => {
  it("counts sends per UTC day", async () => {
    expect(await recordEmailSent(db, day(10))).toBe(1);
    expect(await recordEmailSent(db, day(10) + 1000)).toBe(2);
    expect(await recordEmailSent(db, day(11))).toBe(1);
  });

  it("counts each send through the monitored mailer and warns once a day at the threshold", async () => {
    quietConsole();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(day(20));
      const inner = recordingMailer();
      const mailer = withEmailMonitoring(alertContext(inner, { emailDailyAlertAt: 3 }));
      for (let i = 0; i < 5; i++) {
        await mailer.send({ to: `user${i}@example.test`, subject: "Verify", text: "t", html: "h" });
      }
      const warnings = inner.sent.filter((message) => message.subject.includes("Email warning"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ to: "ops@example.test" });
      expect(warnings[0]?.text).toContain("EMAIL_DAILY_ALERT_AT = 3");
      const [row] = await db.select().from(emailSendCount).where(eq(emailSendCount.day, "2030-01-21"));
      // Five user emails and the warning itself.
      expect(row).toMatchObject({ sent: 6, warned: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a failed send and still throws it to the caller", async () => {
    quietConsole();
    const failing = recordingMailer(() => new EmailSendError("Resend responded 429: too many", 429));
    const mailer = withEmailMonitoring(alertContext(failing, { alertEmails: [] }));
    await expect(mailer.send({ to: "u@example.test", subject: "s", text: "t", html: "h" })).rejects.toBeInstanceOf(
      EmailSendError,
    );
    const rows = await db.select().from(opsFailure).where(eq(opsFailure.key, "HTTP 429"));
    expect(rows[0]).toMatchObject({ source: "email", errorClass: "EmailSendError (HTTP 429)" });
  });

  it("tells the mail Worker's refusals apart, so each kind alerts on its own", async () => {
    quietConsole();
    for (const code of ["app_limit", "total_limit"]) {
      const failing = recordingMailer(() => new EmailSendError("Not sent", 429, code));
      const mailer = withEmailMonitoring(alertContext(failing, { alertEmails: [] }));
      await expect(mailer.send({ to: "u@example.test", subject: "s", text: "t", html: "h" })).rejects.toThrow();
      const [row] = await db
        .select()
        .from(opsFailure)
        .where(eq(opsFailure.key, `HTTP 429 ${code}`));
      expect(row).toMatchObject({ source: "email", errorClass: `EmailSendError (HTTP 429 ${code})` });
    }
  });

  it("never fails a send when counting fails", async () => {
    quietConsole();
    const inner = recordingMailer();
    const broken = { ...alertContext(inner), db: createDb({} as D1Database) };
    await expect(
      withEmailMonitoring(broken).send({ to: "u@example.test", subject: "s", text: "t", html: "h" }),
    ).resolves.toBeUndefined();
    expect(inner.sent).toHaveLength(1);
  });
});

describe("daily summary", () => {
  it("counts the last 24 hours' failures and emails, with no personal data", async () => {
    quietConsole();
    const now = day(30);
    const app = alertContext(recordingMailer(), { alertEmails: [] });
    await reportFailure(app, { source: "request", key: "GET /x", error: new Error("jane@example.test") }, now - 1000);
    await reportFailure(app, { source: "email", key: "HTTP 429", error: new Error("x") }, now - 2000);
    await reportFailure(app, { source: "email", key: "HTTP 429", error: new Error("x") }, now - 3000);
    await recordEmailSent(db, now - 24 * 60 * 60 * 1000);
    await recordEmailSent(db, now);

    const summary = await dailySummary(db, now);
    expect(summary.failures).toEqual(
      expect.arrayContaining([
        { source: "request", failures: 1 },
        { source: "email", failures: 2 },
      ]),
    );
    expect(summary.emailsSentToday).toBe(1);
    expect(summary.emailsSentYesterday).toBe(1);

    const mailer = recordingMailer();
    expect(await sendDailySummary(alertContext(mailer), now)).toEqual({ sent: true });
    expect(mailer.sent[0]?.subject).toContain("Daily summary: 3 failures");
    expect(mailer.sent[0]?.text).toContain("Email send: 2");
    expect(mailer.sent[0]?.text).toContain("If one doesn't arrive");
    expect(JSON.stringify(mailer.sent)).not.toContain("jane");
  });

  it("deletes failure records older than a week", async () => {
    quietConsole();
    const now = day(60);
    const app = alertContext(recordingMailer(), { alertEmails: [] });
    await reportFailure(app, { source: "cron", key: "old", error: 1 }, now - 8 * 24 * 60 * 60 * 1000);
    await sendDailySummary(app, now);
    expect(await db.select().from(opsFailure).where(eq(opsFailure.key, "old"))).toEqual([]);
  });

  it("runs from the daily cron", async () => {
    quietConsole();
    const ctx = createExecutionContext();
    const info = vi.spyOn(console, "info");
    scheduled(createScheduledController({ scheduledTime: Date.now(), cron: "0 8 * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ event: "alert.daily_summary" }));
  });
});
