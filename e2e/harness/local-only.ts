/**
 * The guard at the top of vite.e2e.config.ts: the end-to-end build is for a local run only. A deploy build names
 * its environment in CLOUDFLARE_ENV (see the deploy scripts in package.json), so any value there is refused.
 */
export function assertLocalBuild(env: Record<string, string | undefined>): void {
  if (env.CLOUDFLARE_ENV) {
    throw new Error(
      `vite.e2e.config.ts builds the local end-to-end run only, never an environment (CLOUDFLARE_ENV is "${env.CLOUDFLARE_ENV}").`,
    );
  }
}
