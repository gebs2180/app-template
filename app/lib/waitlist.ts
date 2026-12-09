/** Waitlist facts the page and the server share. Part of the landing-page stack (WAITLIST_ENABLED). */

/** Where deletion requests go. The address must receive mail before the page is launched. */
export const PRIVACY_EMAIL = "privacy@autoshed.app";

export const WAITLIST_LIMITS = { email: 254, name: 120, answer: 1000 } as const;

/**
 * The form's one optional question. Replace it with the question the app's demand test asks, in the same words as
 * any outreach note, so answers compare. Answers are stored as `answer` and exported in the CSV.
 */
export const WAITLIST_QUESTION = "What do you use today for this, and what bothers you most about it?";

/** Hidden field that people never see. A value in it means a script filled in the form. */
export const HONEYPOT_FIELD = "hp_check";

/** The field Cloudflare's Turnstile widget adds to the form. */
export const TURNSTILE_FIELD = "cf-turnstile-response";
