/**
 * The shared mail Worker's contract: `autoshed-mail` (gebs2180/autonomy, workers/autoshed-mail), which holds the lab's
 * one Resend key and sends every app's email. This app reaches it only through the `MAIL` service binding in
 * wrangler.jsonc, whose `props.app` says which app is sending.
 *
 * These shapes are a copy of the Worker's src/types.ts. It only ever adds to them, so an app deployed earlier keeps
 * working: treat a `code` this copy doesn't know like any other failure.
 */

/** The only domain the mail Worker sends from. */
export const SENDER_DOMAIN = "autoshed.app";

export interface MailMessage {
  /** `Name <address@autoshed.app>` or a bare address. */
  from: string;
  /** One address. */
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  /** A second email from the same app with the same key within 24 hours isn't sent again. */
  idempotencyKey?: string;
}

/**
 * - `app_limit`, `total_limit`: over a daily limit; nothing was sent. Starts again at 00:00 UTC.
 * - `bad_app`: the binding has no usable `props.app`.
 * - `bad_sender`: `from` isn't at exactly autoshed.app.
 * - `bad_message`: a field is missing or malformed.
 * - `key_refused`: Resend doesn't accept the mail Worker's key. No app can send until it is replaced.
 * - `rejected`: Resend answered with an error; `status` is its HTTP status.
 * - `no_answer`: Resend didn't answer in time. The email may have gone out.
 * - `unavailable`: the mail Worker's own database didn't answer, so nothing was sent.
 */
export type MailFailureCode =
  | "app_limit"
  | "total_limit"
  | "bad_app"
  | "bad_sender"
  | "bad_message"
  | "key_refused"
  | "rejected"
  | "no_answer"
  | "unavailable";

export type MailResult =
  | { ok: true; id: string | undefined }
  | {
      ok: false;
      code: MailFailureCode;
      /** An HTTP-style status: Resend's own when it answered. */
      status: number;
      /** For logs. Never quotes the message, an address or Resend's text. */
      message: string;
    };

/** What `env.MAIL` offers. */
export interface MailBinding {
  send(message: MailMessage): Promise<MailResult>;
}
