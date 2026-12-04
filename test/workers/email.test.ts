import { describe, expect, it, vi } from "vitest";

import { parseConfig } from "~/lib/config.server";
import { createConsoleMailer, createMailer, createResendMailer, EmailSendError } from "~/lib/email.server";
import { passwordResetEmail, verificationEmail } from "~/lib/emails";

const message = { to: "someone@example.test", subject: "Hello", text: "Hi", html: "<p>Hi</p>" };

describe("Resend mailer", () => {
  it("posts the message with auth, a User-Agent and the idempotency key", async () => {
    const fetchStub = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ id: "email_123" })));
    const mailer = createResendMailer({
      apiKey: "re_emailTestOnly",
      from: "App <noreply@example.test>",
      userAgent: "app-template/1.0",
      fetch: fetchStub,
    });

    await mailer.send({ ...message, idempotencyKey: "verify/user-1" });

    expect(fetchStub).toHaveBeenCalledOnce();
    const [url, init] = fetchStub.mock.calls[0] ?? [];
    expect(url).toBe("https://api.resend.com/emails");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer re_emailTestOnly");
    expect(headers.get("User-Agent")).toBe("app-template/1.0");
    expect(headers.get("Idempotency-Key")).toBe("verify/user-1");
    expect(typeof init?.body).toBe("string");
    expect(JSON.parse(init?.body as string)).toEqual({
      from: "App <noreply@example.test>",
      to: ["someone@example.test"],
      subject: "Hello",
      text: "Hi",
      html: "<p>Hi</p>",
    });
  });

  it("throws with the status when Resend refuses", async () => {
    const fetchStub = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ message: "The domain is not verified" }, { status: 403 })),
    );
    const mailer = createResendMailer({ apiKey: "re_x", from: "a@b.test", userAgent: "ua", fetch: fetchStub });

    const error = await mailer.send(message).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EmailSendError);
    expect((error as EmailSendError).status).toBe(403);
    expect((error as EmailSendError).message).not.toContain("re_x");
  });
});

describe("mailer selection", () => {
  const local = {
    APP_ENV: "local",
    APP_URL: "http://localhost:5173",
    EMAIL_FROM: "App <onboarding@resend.dev>",
    BETTER_AUTH_SECRET: "a".repeat(32),
  };

  it("logs instead of sending locally when there is no API key", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await createMailer(parseConfig(local), "App").send(message);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ event: "email.console", to: message.to }));
    info.mockRestore();
  });

  it("refuses to fall back to the console outside local development", () => {
    const config = { ...parseConfig(local), appEnv: "preview" as const };
    expect(() => createMailer(config, "App")).toThrow();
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
