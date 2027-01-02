/**
 * Outgoing email behind a small interface.
 *
 * - With the `MAIL` service binding (every deployed environment): sends through the lab's shared mail Worker, which
 *   holds the Resend key and the daily limits. This app has no key of its own (app/lib/mail-binding.ts).
 * - Without it (local development only; config validation requires it elsewhere): logs the message, links included, so
 *   you can click verification and reset links from the terminal.
 *
 * Every message carries `Reply-To: SUPPORT_EMAIL` when it is set: mail comes from a noreply address, and a reply
 * to that is dropped. Request code sends through `getMailer` (app/lib/mailer.server.ts), which also counts sends and
 * alerts on failures.
 */
import type { AppConfig, AppEnvName } from "./config.server";
import { log } from "./log.server";
import type { MailBinding, MailResult } from "./mail-binding";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** A second send with the same key within 24 hours is skipped. */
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
    /** The mail Worker's reason (`MailFailureCode`), or "unreachable" when the call itself failed. */
    readonly code?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function createSharedMailer(options: {
  binding: MailBinding;
  from: string;
  /**
   * Goes in front of every idempotency key: preview and production are one app to the mail Worker, and a key such as
   * "today's summary" must not make one of them silence the other.
   */
  appEnv: AppEnvName;
  /** Where replies go. Without it, replies go to `from`. */
  replyTo?: string | undefined;
}): Mailer {
  return {
    async send(message) {
      let result: MailResult;
      try {
        result = await options.binding.send({
          from: options.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          html: message.html,
          ...(options.replyTo ? { replyTo: options.replyTo } : {}),
          ...(message.idempotencyKey ? { idempotencyKey: `${options.appEnv}/${message.idempotencyKey}` } : {}),
        });
      } catch (cause) {
        throw new EmailSendError("The mail Worker didn't answer", 503, "unreachable", { cause });
      }
      if (!result.ok) {
        throw new EmailSendError(
          `The mail Worker didn't send it (${result.code}): ${result.message}`,
          result.status,
          result.code,
        );
      }
      // No subject: like the address, it stays out of the logs.
      log.info("email.sent", { provider: "autoshed-mail", emailId: result.id });
    },
  };
}

export function createConsoleMailer(options: { replyTo?: string | undefined } = {}): Mailer {
  return {
    send(message) {
      log.info("email.console", {
        note: "Local development has no mail binding, so this email was logged instead of sent",
        to: message.to,
        replyTo: options.replyTo,
        subject: message.subject,
        body: message.text,
      });
      return Promise.resolve();
    },
  };
}

export function createMailer(config: AppConfig): Mailer {
  if (config.mail) {
    return createSharedMailer({
      binding: config.mail,
      from: config.emailFrom,
      replyTo: config.supportEmail,
      appEnv: config.appEnv,
    });
  }
  if (config.appEnv !== "local") {
    // parseConfig already refuses this; keep the guard so console mail (which logs links) never runs deployed.
    throw new Error("The MAIL binding is required outside local development");
  }
  return createConsoleMailer({ replyTo: config.supportEmail });
}
