/**
 * Test-only Worker entry for the end-to-end run: the real Worker (workers/app.ts), with its outbound calls to
 * Stripe, Resend and Turnstile answered by the local fake (./outbound.ts, ./fakes.ts). The app's own code is
 * unchanged. Built only by vite.e2e.config.ts (`npm run e2e`); wrangler.jsonc's `main` stays workers/app.ts, so no
 * deploy contains this file.
 */
import { env } from "cloudflare:workers";

import app from "../../workers/app";

import { stubbedFetch } from "./outbound";

globalThis.fetch = stubbedFetch(globalThis.fetch, () => {
  const vars = env as unknown as Record<string, unknown>;
  return { appEnv: vars.APP_ENV, fakeOrigin: vars.E2E_FAKE_ORIGIN };
});

export default app;
