interface ImportMetaEnv {
  /** Short git commit of the build (vite.config.ts); undefined in tests. */
  readonly APP_COMMIT?: string;
}

/**
 * Optional settings that are deliberately not in wrangler.jsonc, so `wrangler types` doesn't generate them:
 * - SENTRY_DSN is not in `secrets.required`, because Wrangler refuses to deploy while a required secret is unset, and
 *   the app must deploy (with error reporting off) before a DSN exists.
 * - MAINTENANCE_BANNER is set and removed with `wrangler secret put` / `wrangler secret delete`, which change only the
 *   setting and need no code deploy. A var in wrangler.jsonc would need a merged PR and a deploy.
 */
interface Env {
  readonly SENTRY_DSN?: string;
  readonly MAINTENANCE_BANNER?: string;
}
