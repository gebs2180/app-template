import { describe, expect, it, vi } from "vitest";

import { parseConfig } from "~/lib/config.server";
import { createConsoleMailer, createMailer, createSharedMailer, EmailSendError } from "~/lib/email.server";
import { passwordResetEmail, verificationEmail } from "~/lib/emails";
import type { MailBinding, MailMessage, MailResult } from "~/lib/mail-binding";

const message = { to: "someone@example.test", subject: "Hello", text: "Hi", html: "<p>Hi</p>" };

/** Stands in for the shared mail Worker: keeps what it was sent and gives one answer. */
function fakeMail(answer: MailResult | Error = { ok: true, id: "email_123" }) {
  const sent: MailMessage[] = [];
  const binding: MailBinding = {
    send(mail) {
      sent.push(mail);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  return { binding, sent };
}

const FROM = "App <noreply@autoshed.app>";

describe("shared mailer", () => {
  it("hands the message to the mail Worker, with Reply-To and the idempotency key", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { binding, sent } = fakeMail();
    const mailer = createSharedMailer({ binding, from: FROM, replyTo: "support@autoshed.app", appEnv: "production" });

    await mailer.send({ ...message, idempotencyKey: "verify/user-1" });

    expect(sent).toEqual([
      { ...message, from: FROM, replyTo: "support@autoshed.app", idempotencyKey: "production/verify/user-1" },
    ]);
    vi.restoreAllMocks();
  });

  it("logs that an email went out without its address or subject: a subject can name a person", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { binding } = fakeMail();
    await createSharedMailer({ binding, from: FROM, appEnv: "production" }).send({
      ...message,
      subject: "App feedback from pat@example.test",
    });
    const lines = info.mock.calls.map((call) => JSON.stringify(call)).join("\n");
    expect(lines).toContain("email.sent");
    expect(lines).not.toContain("feedback from");
    expect(lines).not.toContain("@example.test");
    vi.restoreAllMocks();
  });

  it("leaves out Reply-To and the idempotency key when there are none", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { binding, sent } = fakeMail();
    await createSharedMailer({ binding, from: FROM, appEnv: "production" }).send(message);
    expect(sent).toEqual([{ ...message, from: FROM }]);
    vi.restoreAllMocks();
  });

  it("keeps preview's idempotency keys apart from production's: both are the same app to the mail Worker", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { binding, sent } = fakeMail();
    for (const appEnv of ["preview", "production"] as const) {
      await createSharedMailer({ binding, from: FROM, appEnv }).send({
        ...message,
        idempotencyKey: "summary-2026-12-21",
      });
    }
    expect(new Set(sent.map((mail) => mail.idempotencyKey)).size).toBe(2);
    vi.restoreAllMocks();
  });

  it("throws with the status and the code when the mail Worker doesn't send", async () => {
    const { binding } = fakeMail({ ok: false, code: "key_refused", status: 401, message: "Resend refused the key" });
    const error = await createSharedMailer({ binding, from: FROM, appEnv: "production" })
      .send(message)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EmailSendError);
    expect(error).toMatchObject({ status: 401, code: "key_refused" });
    expect((error as Error).message).toContain("Resend refused the key");
  });

  it("throws the same error when the mail Worker can't be reached", async () => {
    const { binding } = fakeMail(new TypeError("Worker not found"));
    const error = await createSharedMailer({ binding, from: FROM, appEnv: "production" })
      .send(message)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EmailSendError);
    expect(error).toMatchObject({ status: 503, code: "unreachable" });
  });
});

describe("mailer selection", () => {
  const local = {
    APP_ENV: "local",
    APP_URL: "http://localhost:5173",
    EMAIL_FROM: FROM,
    BETTER_AUTH_SECRET: "a".repeat(32),
  };

  it("logs instead of sending locally when there is no mail binding", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await createMailer(parseConfig(local)).send(message);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ event: "email.console", to: message.to }));
    info.mockRestore();
  });

  it("sends through the binding when there is one, locally too", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { binding, sent } = fakeMail();
    await createMailer(parseConfig({ ...local, MAIL: binding })).send(message);
    expect(sent).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it("refuses to fall back to the console outside local development", () => {
    const config = { ...parseConfig(local), appEnv: "preview" as const };
    expect(() => createMailer(config)).toThrow();
  });

  it("console mailer resolves", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    await expect(createConsoleMailer().send(message)).resolves.toBeUndefined();
    vi.restoreAllMocks();
  });
});

describe("email templates", () => {
  it("escape the app name and keep the link", () => {
    const url = "https://app.example.test/api/auth/verify-email?token=abc&callbackURL=%2Fverify-email";
    const email = verificationEmail({ appName: "<Evil & Co>", url });
    expect(email.html).toContain("&lt;Evil &amp; Co&gt;");
    expect(email.html).not.toContain("<Evil");
    expect(email.text).toContain(url);
    expect(email.html).toContain(url.replaceAll("&", "&amp;"));
  });

  it("password reset email names the expiry", () => {
    const email = passwordResetEmail({ appName: "App", url: "https://app.example.test/reset" });
    expect(email.subject).toMatch(/password/i);
    expect(email.text).toMatch(/1 hour/);
  });
});
