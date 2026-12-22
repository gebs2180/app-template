/**
 * Test-only Worker entry for the end-to-end run: the real Worker (workers/app.ts), with its calls to Stripe, Turnstile
 * and the shared mail Worker answered by the local fake (./outbound.ts, ./fakes.ts). The app's own code is
 * unchanged. Built only by vite.e2e.config.ts (`npm run e2e`); wrangler.jsonc's `main` stays workers/app.ts, so no
 * deploy contains this file.
 */
import { env as workerEnv } from "cloudflare:workers";

import app from "../../workers/app";

import { stubbedFetch, stubbedMail } from "./outbound";

const vars = workerEnv as unknown as Record<string, unknown>;
const settings = () => ({ appEnv: vars.APP_ENV, fakeOrigin: vars.E2E_FAKE_ORIGIN });

const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = stubbedFetch(realFetch, settings);

/** One object for the isolate's life, like the real env: the app keeps its parsed config per env object. */
let envWithMail: Env | undefined;
function withMail(env: Env): Env {
  const mail = stubbedMail(realFetch, settings());
  if (!mail) return env;
  envWithMail ??= { ...env, MAIL: mail } as unknown as Env;
  return envWithMail;
}

export default {
  fetch: (request, env, ctx) => app.fetch(request, withMail(env), ctx),
  scheduled: (controller, env, ctx) => app.scheduled(controller, withMail(env), ctx),
} satisfies ExportedHandler<Env>;
