/**
 * Invite codes for ACCESS_MODE "invite".
 *
 * The owner makes a code in /admin and sends its link (`/sign-up?invite=<code>`). Sign-up is refused without a code
 * that is valid: not revoked, not expired, and with uses left. Two checks in Better Auth (auth-config.server.ts), so
 * the browser's sign-up can't skip them:
 * - `hooks.before` on /sign-up/email: `isInviteUsable`, so a bad code is refused the same way whether or not the
 *   email already has an account (no account check through invite errors).
 * - `databaseHooks.user.create.before`: `claimInvite`, one conditional UPDATE, so a code with one use left creates
 *   one account however many sign-ups race for it. A sign-up for an address that already has an account creates no
 *   user, and so uses nothing.
 *
 * Guessing: a code is 26 characters from a 32-letter alphabet (130 bits), and sign-up is rate limited per network
 * (Better Auth's /sign-up/email rule). Only a SHA-256 of the code is stored; the link is shown once, when it's made.
 */
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "../db/client.server";
import { invite } from "../db/schema";
import {
  INVITE_ALPHABET as ALPHABET,
  INVITE_CODE_LENGTH as CODE_LENGTH,
  INVITE_LIMITS,
  INVITE_PARAM,
  InviteCode,
} from "./invites";

export { INVITE_FIELD } from "./invites";

const HINT_LENGTH = 4;

export const NewInviteInput = z.object({
  label: z.string().trim().min(1, "Say who it's for.").max(INVITE_LIMITS.labelMax, "Keep the label short."),
  maxUses: z.coerce
    .number()
    .int("Uses must be a whole number.")
    .min(1, "At least 1 use.")
    .max(INVITE_LIMITS.maxUsesMax, `At most ${INVITE_LIMITS.maxUsesMax} uses.`),
  days: z.coerce
    .number()
    .int("Days must be a whole number.")
    .min(1, "At least 1 day.")
    .max(INVITE_LIMITS.daysMax, `At most ${INVITE_LIMITS.daysMax} days.`),
});
export type NewInvite = z.infer<typeof NewInviteInput>;

function generateCode(): string {
  // 32 letters divide 256 evenly, so taking each byte modulo 32 is unbiased.
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join("");
}

async function hashCode(code: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function inviteLink(appUrl: string, code: string): string {
  return `${appUrl}/sign-up?${new URLSearchParams({ [INVITE_PARAM]: code }).toString()}`;
}

/** Makes a code. Returns the code itself, which isn't stored: show its link to the owner now or never. */
export async function createInvite(db: Database, input: NewInvite, now = Date.now()) {
  const code = generateCode();
  const [row] = await db
    .insert(invite)
    .values({
      codeHash: await hashCode(code),
      label: input.label,
      hint: code.slice(0, HINT_LENGTH),
      maxUses: input.maxUses,
      expiresAt: new Date(now + input.days * 24 * 60 * 60 * 1000),
    })
    .returning({ id: invite.id });
  if (!row) throw new Error("Invite insert returned no row");
  return { id: row.id, code };
}

/** Stops a code from creating more accounts. Accounts it already made are unaffected. */
export async function revokeInvite(db: Database, id: string, now = Date.now()): Promise<void> {
  await db
    .update(invite)
    .set({ revokedAt: new Date(now) })
    .where(and(eq(invite.id, id), isNull(invite.revokedAt)));
}

/** How many invites /admin lists, newest first. */
export const SHOWN_INVITES = 100;

export async function listInvites(db: Database, limit = SHOWN_INVITES) {
  return db
    .select({
      id: invite.id,
      label: invite.label,
      hint: invite.hint,
      uses: invite.uses,
      maxUses: invite.maxUses,
      expiresAt: invite.expiresAt,
      revokedAt: invite.revokedAt,
      createdAt: invite.createdAt,
    })
    .from(invite)
    .orderBy(desc(invite.createdAt))
    .limit(limit);
}

export type InviteStatus = "active" | "used up" | "expired" | "revoked";

export function inviteStatus(
  row: { uses: number; maxUses: number; expiresAt: Date; revokedAt: Date | null },
  now = Date.now(),
): InviteStatus {
  if (row.revokedAt) return "revoked";
  if (row.uses >= row.maxUses) return "used up";
  if (row.expiresAt.getTime() <= now) return "expired";
  return "active";
}

function usable(now: number) {
  return and(isNull(invite.revokedAt), gt(invite.expiresAt, new Date(now)), lt(invite.uses, invite.maxUses));
}

/** Whether `raw` is a code that could create an account now. Uses nothing. */
export async function isInviteUsable(db: Database, raw: unknown, now = Date.now()): Promise<boolean> {
  const parsed = InviteCode.safeParse(raw);
  if (!parsed.success) return false;
  const row = await db
    .select({ id: invite.id })
    .from(invite)
    .where(and(eq(invite.codeHash, await hashCode(parsed.data)), usable(now)))
    .get();
  return row !== undefined;
}

/** Uses one of the code's uses, if it has one left. Atomic: returns false when another sign-up took the last one. */
export async function claimInvite(db: Database, raw: unknown, now = Date.now()): Promise<boolean> {
  const parsed = InviteCode.safeParse(raw);
  if (!parsed.success) return false;
  const rows = await db
    .update(invite)
    .set({ uses: sql`${invite.uses} + 1` })
    .where(and(eq(invite.codeHash, await hashCode(parsed.data)), usable(now)))
    .returning({ id: invite.id });
  return rows.length === 1;
}
