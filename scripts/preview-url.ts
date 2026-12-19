/**
 * Prints the preview environment's APP_URL from `wrangler.jsonc` (`env.preview.vars.APP_URL`), so the CI preview
 * deploy smoke tests whatever host this copy of the template serves, with nothing hard-coded in the workflow.
 *
 *   node scripts/preview-url.ts
 *
 * Exits 1 when the URL is missing or isn't an https origin (a copy whose preview host was never set, say).
 */
import { unstable_readConfig } from "wrangler";

import { isMain } from "./lib/is-main.ts";

/** Checks a preview APP_URL and returns it, or throws naming the problem. */
export function checkPreviewUrl(value: unknown): string {
  if (typeof value !== "string" || value === "") throw new Error("env.preview.vars.APP_URL is not set");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`env.preview.vars.APP_URL is not a URL: ${value}`);
  }
  if (url.protocol !== "https:") throw new Error(`env.preview.vars.APP_URL must be https: ${value}`);
  if (/REPLACE_ME|localhost/i.test(url.hostname))
    throw new Error(`env.preview.vars.APP_URL is a placeholder: ${value}`);
  if (url.origin !== value) throw new Error(`env.preview.vars.APP_URL must be an origin with no path: ${value}`);
  return value;
}

export function previewUrl(configPath = "wrangler.jsonc"): string {
  const config = unstable_readConfig({ config: configPath, env: "preview" });
  return checkPreviewUrl(config.vars.APP_URL);
}

if (isMain(import.meta.url)) {
  try {
    console.log(previewUrl());
  } catch (error) {
    console.error(`preview-url: ${(error as Error).message}`);
    process.exit(1);
  }
}
