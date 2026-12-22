/**
 * The binding that carries the app's email (docs/deploy.md): each deployed environment reaches the shared mail Worker
 * under this app's own name, and no environment asks for a Resend key. Runs in every app made from the template.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";

const repoRoot = resolve(import.meta.dirname, "../..");
const slug = (JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { name: string }).name;
const readEnv = (env?: string) =>
  unstable_readConfig({ config: join(repoRoot, "wrangler.jsonc"), ...(env ? { env } : {}) });

describe("the mail binding in wrangler.jsonc", () => {
  it.each(["preview", "production"])("%s sends through autoshed-mail as this app", (env) => {
    expect(readEnv(env).services).toEqual([
      { binding: "MAIL", service: "autoshed-mail", entrypoint: "MailSender", props: { app: slug } },
    ]);
  });

  it("local development has none, so email is logged to the terminal", () => {
    expect(readEnv().services ?? []).toEqual([]);
  });

  it.each([undefined, "preview", "production"])("%s doesn't ask for a Resend key", (env) => {
    expect(readEnv(env).secrets?.required).toContain("BETTER_AUTH_SECRET");
    expect(readEnv(env).secrets?.required).not.toContain("RESEND_API_KEY");
  });

  it.each(["preview", "production"])("%s warns before the mail Worker's 50 a day for one app", (env) => {
    expect(Number(readEnv(env).vars.EMAIL_DAILY_ALERT_AT)).toBeLessThan(50);
  });
});
