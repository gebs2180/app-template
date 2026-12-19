/** Invite codes: what the sign-up page (browser) and the server share. The rest is in invites.server.ts. */
import { z } from "zod";

/** The form field and sign-up body field that carries the code. */
export const INVITE_FIELD = "inviteCode";
/** The invite link's query parameter: `/sign-up?invite=<code>`. */
export const INVITE_PARAM = "invite";

/** What the owner may choose in /admin. */
export const INVITE_LIMITS = {
  labelMax: 60,
  maxUsesMax: 100,
  daysMax: 90,
  defaultUses: 1,
  defaultDays: 30,
} as const;

/** No 0/o or 1/l, so a code read aloud or retyped survives. */
export const INVITE_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
export const INVITE_CODE_LENGTH = 26;

export const InviteCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(new RegExp(`^[${INVITE_ALPHABET}]{${INVITE_CODE_LENGTH}}$`));
