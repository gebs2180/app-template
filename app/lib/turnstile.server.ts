/** Server-side check of a Cloudflare Turnstile token: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/ */
import { log, serializeError } from "./log.server";
import { TURNSTILE_ORIGIN } from "./security-headers.server";

const VERIFY_URL = `${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`;

export type TurnstileResult = "passed" | "failed" | "unavailable";

export async function verifyTurnstile(input: {
  secretKey: string;
  token: string;
  ip: string | null;
}): Promise<TurnstileResult> {
  // Cloudflare's tokens are at most 2048 characters.
  if (!input.token || input.token.length > 2048) return "failed";
  const body = new URLSearchParams({ secret: input.secretKey, response: input.token });
  if (input.ip) body.set("remoteip", input.ip);
  try {
    const response = await fetch(VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      log.error("turnstile.unavailable", { status: response.status });
      return "unavailable";
    }
    const result = await response.json<{ success?: boolean; "error-codes"?: string[] }>();
    if (result.success === true) return "passed";
    // A wrong secret shows up here as invalid-input-secret.
    log.warn("turnstile.rejected", { errorCodes: result["error-codes"] });
    return "failed";
  } catch (error) {
    log.error("turnstile.unavailable", { error: serializeError(error) });
    return "unavailable";
  }
}
