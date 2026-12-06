/**
 * Runs before `deploy:preview` and `deploy:production`: refuses to build and deploy anything but a clean checkout of
 * `main` that matches `origin/main`. A deploy from a checkout that hadn't pulled the latest merge once put old code
 * on the preview, so a fix that was merged wasn't live and nothing said so.
 *
 *   node scripts/check-deploy.ts
 *
 * Set DEPLOY_ANY_COMMIT=1 to skip it (an emergency rollback from an older commit, say).
 */
import { execFileSync } from "node:child_process";

import { isMain } from "./lib/is-main.ts";

export interface CheckoutState {
  branch: string;
  /** `git status --porcelain` output (tracked files, and untracked ones the build uses): empty when clean. */
  changes: string;
  head: string;
  /** The commit `origin/main` points to after a fetch, or null when the fetch failed. */
  upstream: string | null;
}

export function deployProblems(state: CheckoutState): string[] {
  const problems: string[] = [];
  if (state.branch !== "main") problems.push(`on branch ${state.branch || "(detached)"}, not main: git switch main`);
  if (state.changes.trim() !== "") problems.push("uncommitted changes: commit, stash or discard them");
  if (state.upstream === null) problems.push("couldn't fetch origin/main: check the network and try again");
  else if (state.head !== state.upstream) {
    problems.push(
      `HEAD is ${state.head.slice(0, 7)} but origin/main is ${state.upstream.slice(0, 7)}: git pull (or push) first`,
    );
  }
  return problems;
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function readCheckout(): CheckoutState {
  let upstream: string | null;
  try {
    git("fetch", "--quiet", "origin", "main");
    upstream = git("rev-parse", "origin/main");
  } catch {
    upstream = null;
  }
  return {
    branch: git("branch", "--show-current"),
    // Tracked changes anywhere, plus untracked files where the build would pick them up (a new migration, say).
    changes: [
      git("status", "--porcelain", "--untracked-files=no"),
      git("status", "--porcelain", "--untracked-files=all", "--", "app", "migrations", "workers", "public"),
    ].join("\n"),
    head: git("rev-parse", "HEAD"),
    upstream,
  };
}

if (isMain(import.meta.url)) {
  if (process.env.DEPLOY_ANY_COMMIT === "1") {
    console.warn("check-deploy: skipped (DEPLOY_ANY_COMMIT=1)");
  } else {
    const problems = deployProblems(readCheckout());
    if (problems.length > 0) {
      console.error("Not deploying: this checkout isn't the latest main.");
      for (const problem of problems) console.error(`  - ${problem}`);
      process.exit(1);
    }
    console.log(`check-deploy: deploying main at ${git("rev-parse", "--short", "HEAD")}`);
  }
}
