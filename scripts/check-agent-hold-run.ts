/**
 * Entry point of the agent hold (scripts/check-agent-hold.ts), run by the workflow that has the `agent-hold` job:
 *
 *   node scripts/check-agent-hold-run.ts
 *
 * Reads GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_API_URL and GITHUB_TOKEN from the environment, and
 * GITHUB_REF_NAME in a run started by workflow_dispatch. It has no "is this the main module" guard on purpose: a guard
 * that wrongly said no would end the run with exit 0, which is a pass. Exit 0 only when the check passed; 1 for a
 * failed check and for any error.
 */
import { readFileSync } from "node:fs";

import { type HoldDecision, type HoldEvent, check, checkBranch, errorText, githubApi } from "./check-agent-hold.ts";

function need(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

async function decide(): Promise<HoldDecision> {
  const trigger = need("GITHUB_EVENT_NAME");
  if (trigger === "workflow_dispatch") return checkBranch(process.env.GITHUB_REF_NAME);
  if (trigger !== "pull_request_target") throw new Error("it can't judge a run started by this event");
  const event = JSON.parse(readFileSync(need("GITHUB_EVENT_PATH"), "utf8")) as HoldEvent;
  const api = githubApi(need("GITHUB_API_URL"), event.repository.full_name, event.number, need("GITHUB_TOKEN"));
  return check(event, api);
}

process.exitCode = 1;
try {
  const decision = await decide();
  for (const line of decision.lines) {
    if (decision.pass) console.log(line);
    else console.error(line);
  }
  if (decision.pass) process.exitCode = 0;
} catch (error) {
  console.error(`agent-hold: failed before it could check: ${errorText(error)}`);
}
