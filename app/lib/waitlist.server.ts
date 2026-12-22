/**
 * Joining the waitlist. In order: honeypot, validation, a limit per network, Turnstile (when configured), a limit for
 * everyone, then the insert. Nothing typed into the form is logged.
 */
import { z } from "zod";

import { waitlist } from "../db/schema";
import type { AppContext } from "./app-context.server";
import { formText } from "./forms";
import { log } from "./log.server";
import { clientKey, deleteOldAttempts, takeAttempt } from "./rate-limit.server";
import { trafficSource } from "./traffic";
import { verifyTurnstile } from "./turnstile.server";
import { HONEYPOT_FIELD, TURNSTILE_FIELD, WAITLIST_LIMITS } from "./waitlist";

const HOUR_MS = 60 * 60 * 1000;
/** Counts every try that passes validation, including ones the spam check then refuses. */
export const PER_NETWORK_PER_HOUR = 10;
/** A ceiling on what a flood from many networks can write. Far above what a demand test expects. */
export const TOTAL_PER_HOUR = 100;

const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .transform((value) => value || null);

const WaitlistInput = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(WAITLIST_LIMITS.email, "That email address is too long.")
    .pipe(z.email("Enter your email address, like you@example.com.")),
  name: optionalText(WAITLIST_LIMITS.name, "Keep the name under 120 characters."),
  answer: optionalText(WAITLIST_LIMITS.answer, "Keep your answer under 1,000 characters."),
});

export type WaitlistValues = Record<keyof z.input<typeof WaitlistInput>, string>;

export type JoinResult = { joined: true } | { joined: false; status: number; error: string; values: WaitlistValues };

export async function joinWaitlist(app: AppContext, request: Request, form: FormData): Promise<JoinResult> {
  // Scripts get the same answer as people, so they learn nothing.
  if (formText(form, HONEYPOT_FIELD)) {
    log.info("waitlist.honeypot");
    return { joined: true };
  }

  const values: WaitlistValues = {
    email: formText(form, "email"),
    name: formText(form, "name"),
    answer: formText(form, "answer"),
  };
  const refuse = (status: number, error: string): JoinResult => ({ joined: false, status, error, values });

  const parsed = WaitlistInput.safeParse(values);
  if (!parsed.success) return refuse(400, parsed.error.issues[0]?.message ?? "Check the form and try again.");

  const { db, config } = app;
  const busy = "Too many tries for now. Wait an hour, then try again.";
  await deleteOldAttempts(db);
  const networkKey = await clientKey(request, config.authSecret, "waitlist");
  if (!(await takeAttempt(db, { key: networkKey, max: PER_NETWORK_PER_HOUR, windowMs: HOUR_MS }))) {
    log.warn("waitlist.rate_limited", { scope: "network" });
    return refuse(429, busy);
  }

  if (config.turnstile) {
    const result = await verifyTurnstile({
      secretKey: config.turnstile.secretKey,
      token: formText(form, TURNSTILE_FIELD),
      ip: request.headers.get("cf-connecting-ip"),
    });
    if (result === "failed") {
      return refuse(
        400,
        "The spam check didn't pass. Wait for it to finish, then try again. If it never shows up, turn on JavaScript, turn off any ad blocker for this page and reload.",
      );
    }
    if (result === "unavailable") return refuse(503, "The spam check isn't responding. Try again in a minute.");
  }

  if (!(await takeAttempt(db, { key: "waitlist:all", max: TOTAL_PER_HOUR, windowMs: HOUR_MS }))) {
    log.warn("waitlist.rate_limited", { scope: "all" });
    return refuse(429, busy);
  }

  const source = trafficSource(formText(form, "utmSource"));
  // A second sign-up with the same address changes nothing, and looks the same as the first.
  await db
    .insert(waitlist)
    .values({ ...parsed.data, utmSource: source })
    .onConflictDoNothing({ target: waitlist.email });
  log.info("waitlist.joined", { source });
  return { joined: true };
}
