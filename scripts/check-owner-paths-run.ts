/**
 * Entry point of the owner-only paths gate (scripts/check-owner-paths.ts), run by .github/workflows/owner-paths.yml:
 *
 *   node scripts/check-owner-paths-run.ts
 *
 * Reads GITHUB_EVENT_PATH, GITHUB_API_URL and GITHUB_TOKEN from the environment. It has no "is this the main
 * module" guard on purpose: a guard that wrongly said no would end the run with exit 0, which is a pass. Exit 0 only
 * when the check passed; 1 for a failed check and for any error.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { CONFIG_PATH, type PullRequestEvent, check, errorText, githubApi, parseConfig } from "./check-owner-paths.ts";

function need(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

process.exitCode = 1;
try {
  // The list comes from this checkout, which the workflow takes from main: never from the pull request.
  const config = parseConfig(readFileSync(resolve(import.meta.dirname, "..", CONFIG_PATH), "utf8"));
  const event = JSON.parse(readFileSync(need("GITHUB_EVENT_PATH"), "utf8")) as PullRequestEvent;
  const api = githubApi(need("GITHUB_API_URL"), event.repository.full_name, event.number, need("GITHUB_TOKEN"));
  const decision = await check(config, event, api);
  for (const line of decision.lines) {
    if (decision.pass) console.log(line);
    else console.error(line);
  }
  if (decision.pass) process.exitCode = 0;
} catch (error) {
  console.error(`owner-paths: failed before it could check: ${errorText(error)}`);
}
