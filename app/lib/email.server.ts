/**
 * Outgoing email behind a small interface.
 *
 * - With RESEND_API_KEY set: sends through the Resend HTTP API.
 * - Without it (local development only; config validation requires the key elsewhere): logs the message, links
 *   included, so you can click verification and reset links from the terminal.
 *
 * Every message carries `Reply-To: SUPPORT_EMAIL` when it is set: mail comes from a noreply address, and a reply
 * to that is dropped. Request code sends through `getMailer` (app/lib/mailer.server.ts), which also counts sends and
 * alerts on failures.
 */
import type { AppConfig } from "./config.server";
import { log } from "./log.server";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Resend skips a second send with the same key within 24 hours. */
  idempotencyKey?: string;
}

export interface Mailer {
  send(message: EmailMessage): Promise<void>;
}

export class EmailSendError extends Error {
  override name = "EmailSendError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const RESEND_ENDPOINT = "https://api.resend.com/emails";

export function createResendMailer(options: {
  apiKey: string;
  from: string;
  userAgent: string;
  /** Where replies go. Without it, replies go to `from`. */
  replyTo?: string;
  fetch?: typeof fetch;
}): Mailer {
  const doFetch = options.fetch ?? fetch;
  return {
    async send(message) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
        // Resend rejects requests without a User-Agent (403).
        "User-Agent": options.userAgent,
      };
      if (message.idempotencyKey) headers["Idempotency-Key"] = message.idempotencyKey;

      const response = await doFetch(RESEND_ENDPOINT, {
        method: "POST",
        headers,
        body: JSON.stringify({
          from: options.from,
          to: [message.to],
          ...(options.replyTo ? { reply_to: [options.replyTo] } : {}),
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        // The body explains the failure (bad sender domain, rate limit...). It never echoes the API key.
        const detail = (await response.text()).slice(0, 500);
        throw new EmailSendError(`Resend responded ${response.status}: ${detail}`, response.status);
      }
      const result = await response.json<{ id?: string }>();
      log.info("email.sent", { provider: "resend", emailId: result.id, subject: message.subject });
    },
  };
}

export function createConsoleMailer(options: { replyTo?: string } = {}): Mailer {
  return {
    send(message) {
      log.info("email.console", {
        note: "RESEND_API_KEY is not set, so this email was logged instead of sent",
        to: message.to,
        replyTo: options.replyTo,
        subject: message.subject,
        body: message.text,
      });
      return Promise.resolve();
    },
  };
}

export function createMailer(config: AppConfig, appName: string): Mailer {
  if (config.resendApiKey) {
    return createResendMailer({
      apiKey: config.resendApiKey,
      from: config.emailFrom,
      replyTo: config.supportEmail,
      userAgent: `${appName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}/1.0`,
    });
  }
  if (config.appEnv !== "local") {
    // parseConfig already refuses this; keep the guard so console mail (which logs links) never runs deployed.
    throw new Error("RESEND_API_KEY is required outside local development");
  }
  return createConsoleMailer({ replyTo: config.supportEmail });
}
